// The renderer's whole API: read the derived state, pick a source, set CVT's mode and threshold, Setup. Nothing else.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cvt', {
  /** Calls cb(state) on every change (shape: STATE.md); returns an unsubscribe function. */
  onState(cb) {
    const fn = (_, s) => cb(s);
    ipcRenderer.on('cvt:state', fn);
    return () => ipcRenderer.removeListener('cvt:state', fn);
  },
  /** The current state now (null before the first source is active). */
  getState: () => ipcRenderer.invoke('cvt:get'),
  /** Opens a folder picker and makes the chosen folder the active source (remembered). Resolves true when chosen. */
  addSource: () => ipcRenderer.invoke('cvt:addSource'),
  /** Forgets a folder added with addSource (the default source cannot be removed). */
  removeSource: dir => ipcRenderer.invoke('cvt:removeSource', dir),
  /** Makes one of state.sources[].dir the active source. */
  setSource: dir => ipcRenderer.invoke('cvt:setSource', dir),
  /** CVT's controls: `mode` (off | on), `teach` (true | false) or `renewalThreshold` (tokens), the only keys the app writes. */
  setSetting: (key, value) => ipcRenderer.invoke('cvt:setSetting', key, value),
  /** Setup: a folder picker, then CVT is turned on in that project (MANUAL). Resolves { ok, message, dir, version } or null (cancelled). */
  setup: () => ipcRenderer.invoke('cvt:setup'),
  /** The renewal messages { save, load } (each optional; '' clears). Resolves { ok, message }. */
  setMessages: m => ipcRenderer.invoke('cvt:setMessages', m),
  /** Renewal: 'off', 'ask' (CVT asks at the threshold) or 'auto' (it renews by itself after 3 quiet minutes). */
  setRenewal: choice => ipcRenderer.invoke('cvt:setRenewal', choice),
  /** One project's own mode: 'default' (the general mode), 'off', 'manual' or 'auto'. Applies at that project's next message. */
  setProjectMode: (dir, mode) => ipcRenderer.invoke('cvt:setProjectMode', dir, mode),
  /** Takes CVT out of a project of state.projects. Resolves { ok, message, dir } or null. */
  removeProject: dir => ipcRenderer.invoke('cvt:removeProject', dir),
  /** Shows one session of state.live until unpinned; null follows whichever session an event comes from. */
  pinSession: id => ipcRenderer.invoke('cvt:pinSession', id ?? null),
  /** 'minimize' or 'quit' (the window has no title bar buttons). */
  windowAction: what => ipcRenderer.invoke('cvt:window', what),
  /** Tell main the state with this seq is drawn (the --snapshot flag waits for it). */
  rendered: seq => ipcRenderer.send('cvt:rendered', seq),
});
