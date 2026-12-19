// Uses the bot's existing authenticated site transport. Reading configuration
// never submits a message or image to Clodex. Call only when needed.
export function readAiConfig(site) {
  return site('/ai/config');
}
