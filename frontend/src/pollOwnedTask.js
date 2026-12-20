import { linkedAmazonWorkspace } from './amazonReviewsVocState.js';
import { pollTask } from './taskRequests.js';

// Review collection and VOC share the same cross-project history contract.
export function pollOwnedTask({ load, id, workspaceId, onWorkspaceChange, update, setError, delay }) {
  return pollTask(
    load,
    (item) => {
      if (item.id !== id) return;
      const owner = linkedAmazonWorkspace(item);
      onWorkspaceChange?.(owner);
      if (owner && owner !== workspaceId) return;
      update((rows) => [item, ...rows.filter((row) => row.id !== id)]);
    },
    (error) => setError(error.message),
    delay
  );
}
