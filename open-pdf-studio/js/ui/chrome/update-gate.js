/**
 * The desktop's question about a release before it offers or installs the
 * update the updater found: is it withdrawn, or staged and not this
 * install's turn yet? Answered natively from a signed file of the release
 * (src-tauri/src/update_gate.rs). Nothing about this install is sent.
 */
import { invoke } from '../../core/platform.js';
import { gateRequest, offerAfterGate } from './update-check-policy.js';

/**
 * Ask about `update` (the updater's). `manual`: the person asked for the
 * check, or started the install; the rollout share then does not hold it
 * back. Answers { gate, offer }: `offer` is 'offer', 'none' or 'later'
 * (update-check-policy.js). A question that fails is 'later', never 'offer'.
 */
export async function askReleaseGate(update, manual) {
  const gate = await invoke('update_release_gate', gateRequest(update, manual))
    .catch((e) => ({ state: 'retry', reason: String(e?.message ?? e) }));
  return { gate, offer: offerAfterGate(gate) };
}
