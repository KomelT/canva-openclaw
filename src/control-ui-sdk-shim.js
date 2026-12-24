// The native UI SDK's runtime implementation is identity-only. The host still
// supplies the type/API contract to source code; this tiny build shim prevents
// the browser bundle from depending on a bare "openclaw/*" import.
export function defineControlUiPlugin(plugin) {
  return plugin;
}
