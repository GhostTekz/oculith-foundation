// Standaardwaarden van de AI-koppeling (MCP). Los van constants.ts zodat de
// unit-test ze zonder bundelaar kan lezen; DEFAULT_PREFERENCES neemt ze over.
//
// The AI link is off until the user turns it on (Settings ▸ AI link). To
// change that default, change `mcpEnabled` here: nothing else decides it.
export const MCP_STANDAARD = Object.freeze({
  mcpEnabled: false,
  mcpPort: 9223,
  // Marks preferences saved since the link became off by default, so the
  // one-time change below never runs again on them.
  mcpOffByDefault: true,
});

/**
 * Preferences are stored whole, so every profile saved while the link was on
 * by default holds `mcpEnabled: true` whether or not the user ever looked at
 * the setting. Once, on the first start after the default changed, such a
 * stored "on" is turned off. A stored "on" with a port the user changed is
 * kept: changing the port shows the link was set up on purpose. After this
 * the stored value is the user's own choice and is never touched again.
 * @returns {boolean} true when the link was turned off here
 */
export function migrateAiLinkDefault(loaded) {
  if (!loaded || loaded.mcpOffByDefault === true) return false;
  loaded.mcpOffByDefault = true;
  const ownPort = loaded.mcpPort !== undefined && Number(loaded.mcpPort) !== MCP_STANDAARD.mcpPort;
  if (loaded.mcpEnabled === true && !ownPort) {
    loaded.mcpEnabled = false;
    return true;
  }
  return false;
}

/** Deny the approval cards the AI link of the settings put up. */
export async function denyLinkApprovals(load = () => import('../mcp/addon-tools.js')) {
  try {
    const { denyApprovals } = await load();
    return denyApprovals((card) => card.route === 'link');
  } catch {
    return 0;
  }
}
