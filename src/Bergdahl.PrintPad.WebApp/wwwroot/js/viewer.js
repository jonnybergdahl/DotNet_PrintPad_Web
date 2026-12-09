// Model previews: STEP files and SolidCraft files in an interactive 3D view, and the large view dialog
// (#model-overlay).
//
// three.js and occt-import-js (OpenCascade compiled to WebAssembly, about 7.6 MB) are loaded from the CDN the
// first time a folder with a STEP file is opened. STEP files are turned into triangle meshes in a web worker,
// so a large file doesn't freeze the page. SolidCraft files arrive as GLB meshes that the server made with
// solidcraft-cli (/api/files/model), which need no worker. The meshes are kept per file for as long as the
// page is open.
//
// Without solidcraft-cli on the server, STEP files are also downloaded as STL and 3MF made here (exportStep),
// from a mesh as fine as the mesh quality setting asks for.
//
// Every view draws with one shared WebGL renderer and copies the picture into its own 2D canvas. Browsers only
// allow a handful of WebGL contexts per page, and a folder can hold many models.
//
// Mouse: drag to rotate, right-drag or Shift-drag to pan, wheel to zoom, double-click to reset the view.
// Loaded after shell.js; app.js calls ModelViewer.create, ModelViewer.disposeAll and ModelViewer.openModal.

const ModelViewer = (() => {
    const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js';
    const ORBIT_URL = 'https://cdn.jsdelivr.net/npm/three@0.147.0/examples/js/controls/OrbitControls.js';
    const OCCT_BASE = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';
    // Beyond this many triangles the feature edges are left out; they cost more than they help
    const MAX_EDGE_TRIANGLES = 400000;

    let threePromise = null;
    let worker = null;
    let nextRequestId = 1;
    const pendingParses = new Map(); // request id -> { resolve, reject }
    const meshCache = new Map(); // file URL -> Promise<meshes>
    let renderer = null;
    const cardViews = new Set();

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.crossOrigin = 'anonymous';
            script.onload = resolve;
            script.onerror = () => reject(new Error(`Could not load ${src}`));
            document.head.append(script);
        });
    }

    function loadThree() {
        if (!threePromise) {
            threePromise = loadScript(THREE_URL).then(() => loadScript(ORBIT_URL));
            threePromise.catch(() => { threePromise = null; });
        }
        return threePromise;
    }

    // ---------- STEP parsing in a worker ----------

    function getWorker() {
        if (worker) return worker;
        const code = `
            importScripts(${JSON.stringify(OCCT_BASE + 'occt-import-js.js')});
            const ready = occtimportjs({ locateFile: (name) => ${JSON.stringify(OCCT_BASE)} + name });
            onmessage = async (e) => {
                const { id, buffer, params } = e.data;
                try {
                    const occt = await ready;
                    const result = occt.ReadStepFile(new Uint8Array(buffer), params || null);
                    if (!result || !result.success) throw new Error('This is not a STEP file PrintPad can read');
                    const meshes = [];
                    const transfer = [];
                    for (const m of result.meshes) {
                        const position = new Float32Array(m.attributes.position.array);
                        const normal = m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null;
                        const index = new Uint32Array(m.index.array);
                        transfer.push(position.buffer, index.buffer);
                        if (normal) transfer.push(normal.buffer);
                        const faces = (m.brep_faces || []).filter(f => f.color)
                            .map(f => ({ first: f.first, last: f.last, color: f.color }));
                        meshes.push({ name: m.name, color: m.color || null, faces, position, normal, index });
                    }
                    postMessage({ id, meshes }, transfer);
                } catch (err) {
                    postMessage({ id, error: String((err && err.message) || err) });
                }
            };`;
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        worker = new Worker(url);
        worker.onmessage = (e) => {
            const pending = pendingParses.get(e.data.id);
            if (!pending) return;
            pendingParses.delete(e.data.id);
            if (e.data.error) pending.reject(new Error(e.data.error));
            else pending.resolve(e.data.meshes);
        };
        worker.onerror = (e) => {
            // The library could not be loaded (offline?); fail everything waiting and start over next time
            e.preventDefault();
            for (const pending of pendingParses.values()) pending.reject(new Error('Could not load the STEP reader'));
            pendingParses.clear();
            worker.terminate();
            worker = null;
        };
        return worker;
    }

    // The meshes of the STEP file at url. params (occt-import-js's) sets the units and how fine the mesh is;
    // null is the library's default, used by the 3D views.
    async function readStep(url, params = null) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load the file (${res.status})`);
        const buffer = await res.arrayBuffer();
        return new Promise((resolve, reject) => {
            const id = nextRequestId++;
            pendingParses.set(id, { resolve, reject });
            getWorker().postMessage({ id, buffer, params }, [buffer]);
        });
    }

    // The 3D views' meshes, kept per file
    function parseStep(url) {
        if (!meshCache.has(url)) {
            const promise = readStep(url);
            promise.catch(() => meshCache.delete(url));
            meshCache.set(url, promise);
        }
        return meshCache.get(url);
    }

    // ---------- GLB meshes (SolidCraft files converted by the server) ----------

    const GLB_MAGIC = 0x46546C67; // "glTF"
    const CHUNK_JSON = 0x4E4F534A;
    const CHUNK_BIN = 0x004E4942;
    const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
    const ARRAY_TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };

    // Copies an accessor's values out of the binary chunk into a new typed array (handles strided views)
    function readAccessor(gltf, bin, index) {
        const accessor = gltf.accessors[index];
        const view = gltf.bufferViews[accessor.bufferView];
        const ArrayType = ARRAY_TYPES[accessor.componentType];
        const width = COMPONENTS[accessor.type];
        if (!ArrayType || !width) throw new Error('This model uses a mesh format PrintPad can\'t read');
        const elementBytes = ArrayType.BYTES_PER_ELEMENT * width;
        const stride = view.byteStride || elementBytes;
        const start = bin.byteOffset + (view.byteOffset || 0) + (accessor.byteOffset || 0);
        const out = new ArrayType(accessor.count * width);
        for (let i = 0; i < accessor.count; i++) {
            out.set(new ArrayType(bin.buffer, start + i * stride, width), i * width);
        }
        return out;
    }

    // glTF is Y-up in metres; the views show Z-up millimetres like STEP files
    function gltfToZUpMillimetres() {
        return new THREE.Matrix4().makeRotationX(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1000, 1000, 1000));
    }

    function nodeMatrix(node) {
        if (node.matrix) return new THREE.Matrix4().fromArray(node.matrix);
        const t = node.translation || [0, 0, 0];
        const r = node.rotation || [0, 0, 0, 1];
        const s = node.scale || [1, 1, 1];
        return new THREE.Matrix4().compose(new THREE.Vector3(...t), new THREE.Quaternion(...r), new THREE.Vector3(...s));
    }

    /** The triangle meshes in a GLB file, in the same shape the STEP worker gives. */
    function readGlb(buffer) {
        const data = new DataView(buffer);
        if (buffer.byteLength < 20 || data.getUint32(0, true) !== GLB_MAGIC) throw new Error('This is not a model PrintPad can read');
        let gltf = null;
        let bin = null;
        for (let offset = 12; offset + 8 <= buffer.byteLength;) {
            const length = data.getUint32(offset, true);
            const type = data.getUint32(offset + 4, true);
            if (type === CHUNK_JSON) gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, offset + 8, length)));
            else if (type === CHUNK_BIN) bin = new Uint8Array(buffer, offset + 8, length);
            offset += 8 + length;
        }
        if (!gltf || !bin) throw new Error('This is not a model PrintPad can read');

        const meshes = [];
        const v = new THREE.Vector3();
        const visit = (nodeIndex, parentMatrix) => {
            const node = gltf.nodes[nodeIndex];
            const world = parentMatrix.clone().multiply(nodeMatrix(node));
            const normalMatrix = new THREE.Matrix3().getNormalMatrix(world);
            for (const primitive of node.mesh !== undefined ? gltf.meshes[node.mesh].primitives : []) {
                if ((primitive.mode ?? 4) !== 4 || primitive.attributes.POSITION === undefined) continue; // triangles only
                const positions = Float32Array.from(readAccessor(gltf, bin, primitive.attributes.POSITION));
                const normals = primitive.attributes.NORMAL !== undefined ? Float32Array.from(readAccessor(gltf, bin, primitive.attributes.NORMAL)) : null;
                const count = positions.length / 3;
                const index = primitive.indices !== undefined
                    ? Uint32Array.from(readAccessor(gltf, bin, primitive.indices))
                    : Uint32Array.from({ length: count }, (_, i) => i);
                for (let i = 0; i < count; i++) {
                    v.fromArray(positions, i * 3).applyMatrix4(world).toArray(positions, i * 3);
                    if (normals) v.fromArray(normals, i * 3).applyMatrix3(normalMatrix).normalize().toArray(normals, i * 3);
                }
                // Colours are left to the theme, as for STEP files without colours
                meshes.push({ name: node.name || '', color: null, faces: [], position: positions, normal: normals, index });
            }
            for (const child of node.children || []) visit(child, world);
        };
        const scene = gltf.scenes?.[gltf.scene ?? 0];
        for (const root of scene?.nodes || []) visit(root, gltfToZUpMillimetres());
        return meshes;
    }

    function loadGlb(url) {
        if (!meshCache.has(url)) {
            const promise = (async () => {
                // three.js is only loaded once there is a mesh: without solidcraft-cli the card shows the thumbnail
                const res = await fetch(url);
                if (!res.ok) throw new Error(await errorMessage(res, `Could not load the model (${res.status})`));
                const buffer = await res.arrayBuffer();
                await loadThree();
                return readGlb(buffer);
            })();
            promise.catch(() => meshCache.delete(url));
            meshCache.set(url, promise);
        }
        return meshCache.get(url);
    }

    async function errorMessage(res, fallback) {
        try {
            const body = await res.json();
            return body.error || fallback;
        } catch {
            return fallback;
        }
    }

    async function loadMeshes(url, format) {
        if (format === 'glb') return loadGlb(url);
        const [meshes] = await Promise.all([parseStep(url), loadThree()]);
        return meshes;
    }

    // ---------- STL and 3MF made in the browser (STEP files, when the server has no solidcraft-cli) ----------

    const EXPORT_FORMATS = ['stl', '3mf'];

    // The mesh quality setting as occt-import-js parameters. The chords are those of solidcraft-cli's --quality
    // (2e-4, 5e-5 and 1e-5 of the model's size), so both ways of making a download give much the same mesh.
    const EXPORT_QUALITY = {
        standard: { linearDeflection: 2e-4, angularDeflection: 0.5 },
        fine: { linearDeflection: 5e-5, angularDeflection: 0.25 },
        finest: { linearDeflection: 1e-5, angularDeflection: 0.1 },
    };

    // The meshes with the vertices that share a position merged, so each body is one closed mesh, as slicers
    // expect. OpenCascade gives every face its own vertices, but neighbouring faces share their edge points.
    function weld(meshes) {
        const bodies = [];
        for (const m of meshes) {
            const lookup = new Map();
            const vertices = [];
            const remap = new Uint32Array(m.position.length / 3);
            for (let i = 0; i < remap.length; i++) {
                const x = m.position[i * 3], y = m.position[i * 3 + 1], z = m.position[i * 3 + 2];
                const key = `${x},${y},${z}`;
                let v = lookup.get(key);
                if (v === undefined) {
                    v = vertices.length / 3;
                    lookup.set(key, v);
                    vertices.push(x, y, z);
                }
                remap[i] = v;
            }
            const triangles = [];
            for (let i = 0; i < m.index.length; i += 3) {
                const a = remap[m.index[i]], b = remap[m.index[i + 1]], c = remap[m.index[i + 2]];
                if (a !== b && b !== c && a !== c) triangles.push(a, b, c);
            }
            if (triangles.length) bodies.push({ name: m.name || '', vertices: Float32Array.from(vertices), triangles: Uint32Array.from(triangles) });
        }
        return bodies;
    }

    function toStl(bodies) {
        let count = 0;
        for (const body of bodies) count += body.triangles.length / 3;
        const buffer = new ArrayBuffer(84 + count * 50);
        const data = new DataView(buffer);
        // The 80-byte header must not start with "solid", or readers take the file for text STL
        const header = 'Binary STL made by PrintPad';
        for (let i = 0; i < header.length; i++) data.setUint8(i, header.charCodeAt(i));
        data.setUint32(80, count, true);
        let o = 84;
        for (const { vertices: v, triangles: t } of bodies) {
            for (let i = 0; i < t.length; i += 3) {
                const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
                const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
                const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
                const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
                const length = Math.hypot(nx, ny, nz) || 1;
                for (const value of [nx / length, ny / length, nz / length,
                    v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1], v[c + 2]]) {
                    data.setFloat32(o, value, true);
                    o += 4;
                }
                data.setUint16(o, 0, true);
                o += 2;
            }
        }
        return new Blob([buffer], { type: 'model/stl' });
    }

    function xmlEscape(text) {
        return text.replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
    }

    // The shortest number that reads back as the same 32-bit float: 27.8, not 27.799999237060547
    function xmlNumber(value) {
        for (let digits = 1; digits < 9; digits++) {
            const short = Number(value.toPrecision(digits));
            if (Math.fround(short) === value) return String(short);
        }
        return String(value);
    }

    // The 3MF model part: one object per body, like SolidCraft's 3MF files, so a slicer can place them apart
    function threeMfModel(bodies, title) {
        const parts = [
            '<?xml version="1.0" encoding="UTF-8"?>\n',
            '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
            `<metadata name="Title">${xmlEscape(title)}</metadata>\n`,
            '<metadata name="Application">PrintPad</metadata>\n<resources>\n',
        ];
        bodies.forEach((body, i) => {
            const name = body.name ? ` name="${xmlEscape(body.name)}"` : '';
            const lines = [`<object id="${i + 1}" type="model"${name}><mesh><vertices>`];
            const v = body.vertices, t = body.triangles;
            for (let j = 0; j < v.length; j += 3) {
                lines.push(`<vertex x="${xmlNumber(v[j])}" y="${xmlNumber(v[j + 1])}" z="${xmlNumber(v[j + 2])}"/>`);
            }
            lines.push('</vertices><triangles>');
            for (let j = 0; j < t.length; j += 3) lines.push(`<triangle v1="${t[j]}" v2="${t[j + 1]}" v3="${t[j + 2]}"/>`);
            lines.push('</triangles></mesh></object>\n');
            parts.push(lines.join('\n'));
        });
        parts.push('</resources>\n<build>\n');
        bodies.forEach((_, i) => parts.push(`<item objectid="${i + 1}"/>\n`));
        parts.push('</build>\n</model>\n');
        return parts.join('');
    }

    const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
        + '</Types>\n';
    const RELATIONSHIPS = '<?xml version="1.0" encoding="UTF-8"?>\n'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
        + '</Relationships>\n';

    let crcTable = null;
    function crc32(bytes) {
        if (!crcTable) {
            crcTable = new Uint32Array(256);
            for (let n = 0; n < 256; n++) {
                let c = n;
                for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
                crcTable[n] = c >>> 0;
            }
        }
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    // Deflated with the browser's own CompressionStream; stored as is where there is none
    async function deflate(bytes) {
        if (typeof CompressionStream === 'undefined') return null;
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    // A zip file (a 3MF file is one) of files given as { name, text }
    async function zip(files, type) {
        const now = new Date();
        const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
        const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
        const parts = [];
        const directory = [];
        let offset = 0;
        for (const file of files) {
            const name = new TextEncoder().encode(file.name);
            const data = new TextEncoder().encode(file.text);
            const compressed = await deflate(data);
            const body = compressed || data;
            const fields = (view, at) => {
                view.setUint16(at, 20, true); // version needed: 2.0
                view.setUint16(at + 2, 0x0800, true); // UTF-8 names
                view.setUint16(at + 4, compressed ? 8 : 0, true);
                view.setUint16(at + 6, time, true);
                view.setUint16(at + 8, date, true);
                view.setUint32(at + 10, crc32(data), true);
                view.setUint32(at + 14, body.length, true);
                view.setUint32(at + 18, data.length, true);
                view.setUint16(at + 22, name.length, true);
            };
            const local = new DataView(new ArrayBuffer(30));
            local.setUint32(0, 0x04034B50, true);
            fields(local, 4);
            parts.push(local.buffer, name, body);
            const entry = new DataView(new ArrayBuffer(46));
            entry.setUint32(0, 0x02014B50, true);
            entry.setUint16(4, 20, true); // made by: 2.0
            fields(entry, 6);
            entry.setUint32(42, offset, true);
            directory.push(entry.buffer, name);
            offset += 30 + name.length + body.length;
        }
        const directorySize = directory.reduce((sum, part) => sum + part.byteLength, 0);
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054B50, true);
        end.setUint16(8, files.length, true);
        end.setUint16(10, files.length, true);
        end.setUint32(12, directorySize, true);
        end.setUint32(16, offset, true);
        return new Blob([...parts, ...directory, end.buffer], { type });
    }

    function to3mf(bodies, title) {
        return zip([
            { name: '[Content_Types].xml', text: CONTENT_TYPES },
            { name: '_rels/.rels', text: RELATIONSHIPS },
            { name: '3D/3dmodel.model', text: threeMfModel(bodies, title) },
        ], 'model/3mf');
    }

    /**
     * The STEP file at url as an STL or 3MF file (format "stl" or "3mf") in millimetres. quality is the mesh
     * quality setting ("standard", "fine" or "finest"); title names the model inside a 3MF file. Resolves to a Blob.
     */
    async function exportStep(url, format, title, quality = 'standard') {
        const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio',
            ...(EXPORT_QUALITY[quality] || EXPORT_QUALITY.standard) };
        const bodies = weld(await readStep(url, params));
        if (!bodies.length) throw new Error('This file holds no geometry');
        return format === '3mf' ? to3mf(bodies, title) : toStl(bodies);
    }

    // ---------- Rendering ----------

    function isDark() {
        const explicit = document.documentElement.getAttribute('data-theme');
        if (explicit) return explicit === 'dark';
        return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }

    function palette() {
        return isDark()
            ? { body: 0x9aa6b1, edge: 0x0b0d0f, edgeOpacity: 0.55 }
            : { body: 0xb9c2ca, edge: 0x22272c, edgeOpacity: 0.4 };
    }

    function sharedRenderer() {
        if (!renderer) {
            renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
            renderer.setPixelRatio(1); // sizes below are in device pixels already
            renderer.setClearColor(0x000000, 0);
            renderer.outputEncoding = THREE.sRGBEncoding;
        }
        return renderer;
    }

    function buildModel(meshes) {
        const colors = palette();
        const group = new THREE.Group();
        const disposables = [];
        let triangles = 0;
        for (const m of meshes) triangles += m.index.length / 3;
        const withEdges = triangles <= MAX_EDGE_TRIANGLES;

        for (const m of meshes) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
            if (m.normal) geometry.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
            geometry.setIndex(new THREE.BufferAttribute(m.index, 1));
            if (!m.normal) geometry.computeVertexNormals();
            disposables.push(geometry);

            const baseColor = m.color ? new THREE.Color(m.color[0], m.color[1], m.color[2]) : new THREE.Color(colors.body);
            const materials = [new THREE.MeshStandardMaterial({
                color: baseColor, metalness: 0.05, roughness: 0.75, side: THREE.DoubleSide,
                polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
            })];
            materials[0].userData.themed = !m.color;

            // Faces with their own colour (from the STEP file) become geometry groups with their own material
            if (m.faces.length) {
                const byColor = new Map();
                const total = m.index.length / 3;
                let cursor = 0;
                const faces = [...m.faces].sort((a, b) => a.first - b.first);
                for (const face of faces) {
                    if (face.first > cursor) geometry.addGroup(cursor * 3, (face.first - cursor) * 3, 0);
                    const key = face.color.join(',');
                    if (!byColor.has(key)) {
                        const material = materials[0].clone();
                        material.color = new THREE.Color(face.color[0], face.color[1], face.color[2]);
                        material.userData.themed = false;
                        byColor.set(key, materials.length);
                        materials.push(material);
                    }
                    geometry.addGroup(face.first * 3, (face.last - face.first + 1) * 3, byColor.get(key));
                    cursor = face.last + 1;
                }
                if (cursor < total) geometry.addGroup(cursor * 3, (total - cursor) * 3, 0);
            }
            disposables.push(...materials);
            group.add(new THREE.Mesh(geometry, materials.length === 1 ? materials[0] : materials));

            if (withEdges) {
                const edges = new THREE.EdgesGeometry(geometry, 30);
                const lineMaterial = new THREE.LineBasicMaterial({ color: colors.edge, transparent: true, opacity: colors.edgeOpacity });
                lineMaterial.userData.edge = true;
                disposables.push(edges, lineMaterial);
                group.add(new THREE.LineSegments(edges, lineMaterial));
            }
        }
        return { group, disposables };
    }

    // One interactive view of a model in a container element. format is "step" or "glb"; onError, when given,
    // is called instead of showing the error in the view.
    class View {
        constructor(container, url, { format = 'step', onError = null } = {}) {
            this.container = container;
            this.url = url;
            this.format = format;
            this.onError = onError;
            this.disposed = false;
            this.started = false;
            this.status = document.createElement('div');
            this.status.className = 'model-status';
            this.setStatus('deployed_code', 'Loading…');
            container.append(this.status);
        }

        setStatus(icon, text, error = false) {
            this.status.hidden = !text;
            this.status.classList.toggle('error', error);
            this.status.innerHTML = '';
            if (!text) return;
            const iconEl = document.createElement('span');
            iconEl.className = 'icon';
            iconEl.textContent = icon;
            const textEl = document.createElement('span');
            textEl.textContent = text;
            this.status.append(iconEl, textEl);
        }

        async start() {
            if (this.started || this.disposed) return;
            this.started = true;
            try {
                const meshes = await loadMeshes(this.url, this.format);
                if (this.disposed) return;
                if (!meshes.length) {
                    this.setStatus('deployed_code', 'This file holds no geometry');
                    return;
                }
                this.setup(meshes);
                this.setStatus(null, '');
            } catch (err) {
                if (this.disposed) return;
                if (this.onError) {
                    this.setStatus(null, '');
                    this.onError(err);
                } else {
                    this.setStatus('error', err.message || 'Could not show this model', true);
                }
            }
        }

        setup(meshes) {
            this.canvas = document.createElement('canvas');
            this.canvas.setAttribute('role', 'img');
            this.canvas.setAttribute('aria-label', '3D view of the model. Drag to rotate, scroll to zoom, double-click to reset.');
            this.container.prepend(this.canvas);
            this.ctx = this.canvas.getContext('2d');

            this.scene = new THREE.Scene();
            const model = buildModel(meshes);
            this.model = model;
            this.scene.add(model.group);

            this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
            this.camera.up.set(0, 0, 1); // STEP models are usually Z-up
            this.scene.add(this.camera);
            this.scene.add(new THREE.AmbientLight(0xffffff, 0.45));
            this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f96, 0.35));
            const key = new THREE.DirectionalLight(0xffffff, 0.75);
            key.position.set(1, 1.5, 2);
            this.camera.add(key); // the light follows the camera, so the side you look at is lit

            this.controls = new THREE.OrbitControls(this.camera, this.canvas);
            this.controls.screenSpacePanning = true;
            this.controls.addEventListener('change', () => this.render());

            this.canvas.addEventListener('dblclick', () => this.resetView());
            this.resizeObserver = new ResizeObserver(() => this.render());
            this.resizeObserver.observe(this.container);
            this.resetView();
        }

        resetView() {
            if (!this.camera) return;
            const box = new THREE.Box3().setFromObject(this.model.group);
            const sphere = box.getBoundingSphere(new THREE.Sphere());
            const radius = Math.max(sphere.radius, 1e-3);
            const fov = THREE.MathUtils.degToRad(this.camera.fov);
            // Fit the bounding sphere into the narrower of the two view angles, with a little margin
            const aspect = Math.max(this.container.clientWidth, 1) / Math.max(this.container.clientHeight, 1);
            const halfAngle = Math.min(fov / 2, Math.atan(Math.tan(fov / 2) * aspect));
            const distance = radius / Math.sin(halfAngle) * 1.15;
            const direction = new THREE.Vector3(1, -1.25, 0.9).normalize();
            this.camera.position.copy(sphere.center).addScaledVector(direction, distance);
            this.camera.near = distance / 100;
            this.camera.far = distance * 100;
            this.camera.updateProjectionMatrix();
            this.controls.target.copy(sphere.center);
            this.controls.update();
            this.render();
        }

        applyTheme() {
            if (!this.model) return;
            const colors = palette();
            for (const item of this.model.disposables) {
                if (!item.isMaterial) continue;
                if (item.userData.edge) {
                    item.color.setHex(colors.edge);
                    item.opacity = colors.edgeOpacity;
                } else if (item.userData.themed) {
                    item.color.setHex(colors.body);
                }
            }
            this.render();
        }

        render() {
            if (this.disposed || !this.canvas) return;
            const ratio = window.devicePixelRatio || 1;
            const width = Math.max(1, Math.round(this.container.clientWidth * ratio));
            const height = Math.max(1, Math.round(this.container.clientHeight * ratio));
            if (this.canvas.width !== width || this.canvas.height !== height) {
                this.canvas.width = width;
                this.canvas.height = height;
            }
            this.camera.aspect = width / height;
            this.camera.updateProjectionMatrix();
            const r = sharedRenderer();
            r.setSize(width, height, false);
            r.render(this.scene, this.camera);
            this.ctx.clearRect(0, 0, width, height);
            this.ctx.drawImage(r.domElement, 0, 0, width, height);
        }

        dispose() {
            this.disposed = true;
            this.resizeObserver?.disconnect();
            this.controls?.dispose();
            for (const item of this.model?.disposables || []) item.dispose();
            this.canvas?.remove();
            this.status.remove();
        }
    }

    // Views in the folder page start when they scroll into sight
    const visibility = 'IntersectionObserver' in window
        ? new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                visibility.unobserve(entry.target);
                entry.target.__modelView?.start();
            }
        }, { rootMargin: '200px' })
        : null;

    /**
     * An interactive 3D view of the model at url, inside container (a .model-stage). options: format ("step",
     * the default, or "glb") and onError (called with the error instead of showing it).
     */
    function create(container, url, options) {
        const view = new View(container, url, options);
        cardViews.add(view);
        container.__modelView = view;
        if (visibility) visibility.observe(container);
        else view.start();
        return view;
    }

    /** Removes every view made with create (the folder page is about to show another folder). */
    function disposeAll() {
        for (const view of cardViews) {
            visibility?.unobserve(view.container);
            view.dispose();
        }
        cardViews.clear();
    }

    function applyTheme() {
        for (const view of cardViews) view.applyTheme();
        modalView?.applyTheme();
    }
    new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

    // ---------- The large view dialog ----------

    const overlay = document.getElementById('model-overlay');
    const stage = document.getElementById('model-stage');
    const titleEl = document.getElementById('model-title');
    const downloadSlot = document.getElementById('model-download');
    const resetBtn = document.getElementById('model-reset-btn');
    let modalView = null;
    let returnFocus = null;

    function showModalImage(title, imageUrl) {
        resetBtn.hidden = true;
        const img = document.createElement('img');
        img.src = imageUrl;
        img.alt = title;
        img.className = 'modal-viewer-image';
        stage.append(img);
    }

    /**
     * Opens the large view. kind "step" shows the STEP file at url in 3D. kind "sc" shows the GLB mesh at url
     * in 3D, or imageUrl (the SolidCraft thumbnail) when there is no mesh. kind "image" shows imageUrl.
     */
    // download: the download button or menu to show in the header
    function openModal({ title, kind, url, imageUrl, download }) {
        closeModal();
        returnFocus = document.activeElement;
        titleEl.textContent = title;
        downloadSlot.replaceChildren(download);
        resetBtn.hidden = kind === 'image';
        overlay.classList.add('active');
        if (kind === 'step') {
            modalView = new View(stage, url);
            modalView.start();
        } else if (kind === 'sc') {
            const view = new View(stage, url, {
                format: 'glb',
                onError: () => {
                    if (modalView !== view) return;
                    view.dispose();
                    modalView = null;
                    showModalImage(title, imageUrl);
                },
            });
            modalView = view;
            view.start();
        } else {
            showModalImage(title, imageUrl);
        }
        document.getElementById('model-close-btn').focus();
    }

    function closeModal() {
        if (!overlay.classList.contains('active')) return;
        overlay.classList.remove('active');
        modalView?.dispose();
        modalView = null;
        stage.replaceChildren();
        downloadSlot.replaceChildren();
        returnFocus?.focus?.();
        returnFocus = null;
    }

    document.getElementById('model-close-btn').addEventListener('click', closeModal);
    resetBtn.addEventListener('click', () => modalView?.resetView());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    document.addEventListener('keydown', (e) => {
        // Escape closes an open download menu first (shell.js), then the view
        if (e.key === 'Escape' && overlay.classList.contains('active') && !overlay.querySelector('.dropdown-menu:not([hidden])')) {
            e.stopPropagation();
            closeModal();
        }
    }, true);

    return { create, disposeAll, openModal, closeModal, exportStep, EXPORT_FORMATS };
})();
