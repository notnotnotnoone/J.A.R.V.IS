import { useEffect, useReducer, useRef } from 'preact/hooks';

const IDLE = 600;

// Text the app does not have yet, by field. It outlives the screen, so leaving after a failed save loses nothing.
const unsaved = new Map();

// A text field that saves itself. While it has focus or unsaved text, a new state never replaces it.
// `key` names the field across screens. `save` resolves to whether it worked.
export function useField(key, server, save, connected) {
  const [, redraw] = useReducer((n) => n + 1, 0);
  const ref = useRef(null);
  const field = (ref.current ??= {
    text: unsaved.get(key) ?? server, server, missed: false, dirty: unsaved.has(key),
    focused: false, timer: 0, saving: null, sent: null,
  });
  field.save = save;
  if (server !== field.server) {
    field.server = server;
    if (field.focused || field.dirty) field.missed = true;
    else field.text = server;
  }

  // Returns null when there is nothing left to save.
  const flush = () => {
    clearTimeout(field.timer);
    if (!field.dirty || field.sent === field.text) return field.saving;
    const text = field.text;
    field.sent = text;
    const saving = (field.saving ?? Promise.resolve())
      .then(() => field.save(text))
      .then((ok) => {
        if (field.sent === text) field.sent = null;
        if (ok && field.text === text) {
          field.dirty = false;
          field.missed = false;
        }
        if (ok && unsaved.get(key) === text) unsaved.delete(key);
        if (field.saving === saving) field.saving = null;
        return ok;
      });
    field.saving = saving;
    return saving;
  };

  useEffect(() => {
    addEventListener('pagehide', flush);
    return () => {
      removeEventListener('pagehide', flush);
      flush();
    };
  }, []);
  useEffect(() => {
    if (connected) flush();
  }, [connected]);

  return {
    text: field.text,
    flush,
    props: {
      value: field.text,
      onInput: (event) => {
        field.text = event.currentTarget.value;
        field.dirty = true;
        unsaved.set(key, field.text);
        clearTimeout(field.timer);
        field.timer = setTimeout(flush, IDLE);
        redraw();
      },
      onFocus: () => {
        field.focused = true;
      },
      onBlur: (event) => {
        // Switching to another window also blurs, but the field keeps the focus.
        field.focused = document.activeElement === event.currentTarget;
        if (!flush() && !field.focused && field.missed) {
          field.text = field.server;
          field.missed = false;
          redraw();
        }
      },
    },
  };
}
