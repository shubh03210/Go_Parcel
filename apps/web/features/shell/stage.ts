// The release stage, read on the server at request time (APP_STAGE, validated by instrumentation.ts).
// `alpha` shows the SIMULATION banner on every screen (architecture §14.4, App Flow §2.2).

export function isSimulation(): boolean {
  return process.env['APP_STAGE'] !== 'pilot';
}
