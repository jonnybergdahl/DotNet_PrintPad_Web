// Model previews: STEP files and SolidCraft files in an interactive 3D view, and the large view dialog
// (#model-overlay).
//
// three.js and occt-import-js (OpenCascade compiled to WebAssembly, about 7.6 MB) are loaded from the CDN the
// first time a folder with a STEP file is opened. STEP files are turned into triangle meshes in a web worker,
// so a large file doesn't freeze the page. SolidCraft files arrive as GLB meshes that the server made with
// solidcraft-cli (/api/files/model), which need no worker. The meshes are kept per file for as long as the
// page is open.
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
                const { id, buffer } = e.data;
                try {
                    const occt = await ready;
                    const result = occt.ReadStepFile(new Uint8Array(buffer), null);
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

    function parseStep(url) {
        if (!meshCache.has(url)) {
            const promise = (async () => {
                const res = await fetch(url);
                if (!res.ok) throw new Error(`Could not load the file (${res.status})`);
                const buffer = await res.arrayBuffer();
                return new Promise((resolve, reject) => {
                    const id = nextRequestId++;
                    pendingParses.set(id, { resolve, reject });
                    getWorker().postMessage({ id, buffer }, [buffer]);
                });
            })();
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

    return { create, disposeAll, openModal, closeModal };
})();
