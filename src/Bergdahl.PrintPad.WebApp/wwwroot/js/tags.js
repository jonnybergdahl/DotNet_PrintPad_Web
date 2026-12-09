// Tags input (topics), like the topics field on GitHub.
//
// <div class="field">
//   <label for="topics-input">Topics</label>
//   <div class="tags" data-tags data-tags-suggestions="home-assistant, esp32, python" data-tags-max="20">
//     <input id="topics-input" class="tags-input" type="text" autocomplete="off">
//     <input type="hidden" name="topics" value="home-assistant,esp32">
//   </div>
//   <small class="field-hint">…</small>
// </div>
//
// The hidden input holds the tags as a comma-separated list, so a form saves it like any other field.
// It fires "change" whenever a tag is added or removed. To set the tags from a script, set its
// value and dispatch a "change" event on it; the chips follow.
//
// Keys: Enter, comma or space adds the typed tag, Backspace in an empty field removes the last one,
// arrow keys move through the suggestions, Enter ticks or unticks the highlighted one, Escape closes them.
// Leaving the field adds what was typed. Pasting "a, b c" adds all three.
//
// Tags follow GitHub's rules, but allow letters from any language: lower case (typed capitals are
// lowered), letters, digits and hyphens, starting with a letter or digit, at most 50 characters.
// Suggestions come from data-tags-suggestions. A real app can replace suggest() with a call to its backend.
//
// Load this before js/settings.js, so a form reset restores the tags written in the markup.
//
// PrintPad: copied from the template. The only change is that the suggestions are the topics in use,
// most used first, loaded from /api/topics each time the field gets focus (see loadPool).

(function () {
  const MAX_LENGTH = 50;
  const MAX_OPTIONS = 10;
  const VALID = /^[\p{Ll}\p{Lo}\p{Nd}][\p{Ll}\p{Lo}\p{Nd}-]*$/u;
  const SEPARATOR = /[\s,]+/;

  for (const root of document.querySelectorAll("[data-tags]")) setup(root);

  function setup(root) {
    const input = root.querySelector(".tags-input");
    const hidden = root.querySelector("input[type='hidden']");
    if (!input || !hidden) return;

    const id = input.id || `tags-${Math.random().toString(36).slice(2, 8)}`;
    input.id = id;
    const label = document.querySelector(`label[for="${id}"]`)?.textContent.trim() || "Tags";
    const max = Number(root.dataset.tagsMax) || 20;
    let pool = split(root.dataset.tagsSuggestions || "");

    // PrintPad: the topics other folders use, most used first
    async function loadPool() {
      try {
        const res = await fetch("/api/topics");
        if (!res.ok) return;
        const topics = await res.json();
        pool = topics.sort((a, b) => b.count - a.count).map((t) => String(t.topic).toLowerCase());
        // Typed before the list arrived: show the matches now
        if (document.activeElement === input && input.value.trim() && error.hidden) renderOptions(false);
      } catch {
        /* keep the last list */
      }
    }
    const initial = hidden.value;

    let tags = parse(hidden.value);
    let options = [];
    let active = -1;

    // Chips, in the same flex row as the text field
    const list = document.createElement("ul");
    list.className = "tags-list";
    list.setAttribute("role", "list"); // display: contents drops list semantics in some browsers
    list.setAttribute("aria-label", label);
    input.before(list);

    // Suggestions
    const listbox = document.createElement("ul");
    listbox.className = "tags-options";
    listbox.id = `${id}-options`;
    listbox.setAttribute("role", "listbox");
    listbox.setAttribute("aria-label", `${label} suggestions`);
    listbox.setAttribute("aria-multiselectable", "true");
    listbox.hidden = true;
    root.append(listbox);

    // Screen reader announcements, and a visible error below the field
    const live = document.createElement("span");
    live.className = "visually-hidden";
    live.setAttribute("role", "status");
    root.append(live);

    const error = document.createElement("p");
    error.className = "field-error";
    error.id = `${id}-error`;
    error.hidden = true;
    root.after(error);

    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", listbox.id);
    input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), error.id].filter(Boolean).join(" "));

    // ---------- Tags ----------

    function renderTags() {
      list.replaceChildren(
        ...tags.map((tag) => {
          const li = document.createElement("li");
          li.className = "tag";
          const text = document.createElement("span");
          text.textContent = tag;
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "tag-remove";
          remove.setAttribute("aria-label", `Remove ${tag}`);
          remove.title = `Remove ${tag}`;
          remove.innerHTML = '<span class="icon">close</span>';
          remove.addEventListener("click", () => {
            removeTag(tag);
            input.focus();
          });
          li.append(text, remove);
          return li;
        })
      );
      hidden.value = tags.join(",");
    }

    function changed() {
      renderTags();
      hidden.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // Returns false, and shows why, when the tag can't be added.
    function addTag(raw) {
      const tag = raw.trim().toLowerCase();
      if (!tag || tags.includes(tag)) return true;
      const problem =
        tag.length > MAX_LENGTH
          ? `Keep it to ${MAX_LENGTH} characters or less.`
          : !VALID.test(tag)
            ? "Use letters, numbers and hyphens, and start with a letter or number."
            : tags.length >= max
              ? `You can add up to ${max}.`
              : "";
      if (problem) {
        showError(problem);
        return false;
      }
      tags.push(tag);
      changed();
      announce(`Added ${tag}`);
      return true;
    }

    function removeTag(tag) {
      tags = tags.filter((t) => t !== tag);
      changed();
      announce(`Removed ${tag}`);
    }

    // Adds the tags typed so far. With keepLast, the text after the last separator stays in the field.
    function commitTyped(keepLast) {
      const parts = input.value.split(SEPARATOR);
      const rest = keepLast ? parts.pop() : "";
      let failed = "";
      for (const part of parts) {
        if (!addTag(part) && !failed) failed = part.trim();
      }
      input.value = failed || rest;
    }

    function showError(text) {
      error.textContent = text;
      error.hidden = false;
      announce(text);
    }

    function clearError() {
      error.textContent = "";
      error.hidden = true;
    }

    function announce(text) {
      live.textContent = text;
    }

    // ---------- Suggestions ----------

    function suggest(query) {
      const q = query.trim().toLowerCase();
      if (!q) return pool;
      const starts = pool.filter((s) => s.startsWith(q));
      const contains = pool.filter((s) => !s.startsWith(q) && s.includes(q));
      return [...starts, ...contains];
    }

    function renderOptions(showAll) {
      const q = input.value.trim().toLowerCase();
      if (!q && !showAll) return setOpen(false);

      // The typed text comes first, like on GitHub, then matching suggestions
      options = [...(q ? [q] : []), ...suggest(q).filter((s) => s !== q)].slice(0, MAX_OPTIONS);
      active = options.length ? 0 : -1;
      if (!options.length) return setOpen(false);

      listbox.replaceChildren(
        ...options.map((name, i) => {
          const li = document.createElement("li");
          li.className = "tags-option";
          if (name === q && !pool.includes(q)) li.classList.add("tags-option-typed");
          li.id = `${id}-option-${i}`;
          li.setAttribute("role", "option");
          li.innerHTML = '<span class="icon"></span><span></span>';
          li.lastChild.textContent = name;
          li.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the field
          li.addEventListener("click", () => toggle(name));
          return li;
        })
      );
      markSelected();
      setOpen(true);
      highlight();
    }

    function markSelected() {
      for (const li of listbox.children) {
        const selected = tags.includes(li.lastChild.textContent);
        li.setAttribute("aria-selected", String(selected));
        li.firstChild.textContent = selected ? "check_box" : "check_box_outline_blank";
      }
    }

    function highlight() {
      [...listbox.children].forEach((li, i) => {
        li.classList.toggle("is-active", i === active);
        if (i === active) li.scrollIntoView({ block: "nearest" });
      });
      if (active >= 0) input.setAttribute("aria-activedescendant", `${id}-option-${active}`);
      else input.removeAttribute("aria-activedescendant");
    }

    function setOpen(open) {
      listbox.hidden = !open;
      input.setAttribute("aria-expanded", String(open));
      if (!open) {
        active = -1;
        input.removeAttribute("aria-activedescendant");
      }
    }

    function toggle(name) {
      clearError();
      if (tags.includes(name)) removeTag(name);
      else if (!addTag(name)) return;
      input.value = "";
      setOpen(false);
    }

    // ---------- Events ----------

    input.addEventListener("input", () => {
      clearError();
      if (SEPARATOR.test(input.value)) commitTyped(true);
      if (error.hidden) renderOptions(false);
      else setOpen(false); // keep the error in view
    });

    input.addEventListener("keydown", (e) => {
      const open = !listbox.hidden;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!open) return renderOptions(true);
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
        highlight();
      } else if (e.key === "Enter") {
        if (open && options[active]) {
          e.preventDefault();
          toggle(options[active]);
        } else if (input.value.trim()) {
          e.preventDefault(); // add the tag instead of submitting the form
          clearError();
          commitTyped(false);
        }
      } else if (e.key === "Escape" && open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if (e.key === "Backspace" && !input.value && tags.length) {
        removeTag(tags[tags.length - 1]);
      }
    });

    input.addEventListener("focus", loadPool);

    input.addEventListener("blur", () => {
      setOpen(false);
      if (input.value.trim()) commitTyped(false);
    });

    // Clicking the empty part of the box focuses the field
    root.addEventListener("mousedown", (e) => {
      if (e.target === root || e.target === list) {
        e.preventDefault();
        input.focus();
      }
    });

    // Value set from a script (for example js/settings.js loading saved settings)
    hidden.addEventListener("change", () => {
      const next = parse(hidden.value);
      if (next.join(",") === tags.join(",")) return;
      tags = next;
      renderTags();
    });

    // A form reset doesn't restore hidden inputs, so put back the tags from the markup
    hidden.form?.addEventListener("reset", () => {
      setTimeout(() => {
        tags = parse(initial);
        input.value = "";
        clearError();
        renderTags();
      });
    });

    renderTags();
  }

  function split(text) {
    return text
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }

  function parse(text) {
    return [...new Set(split(text))];
  }
})();
