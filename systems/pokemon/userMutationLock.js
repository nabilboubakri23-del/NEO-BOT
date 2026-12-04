const queues = new Map();

async function acquire(key) {
  const previous = queues.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  queues.set(key, current);
  await previous;
  return () => {
    if (queues.get(key) === current) queues.delete(key);
    release();
  };
}

/** Serialize mutations for one trainer within this Node.js process only. */
export async function withUserMutationLock(userKey, operation) {
  return withUserMutationLocks([userKey], operation);
}

/** Acquire multiple trainer locks in stable order to avoid in-process deadlocks. */
export async function withUserMutationLocks(userKeys, operation) {
  const keys = [...new Set(userKeys.map((key) => String(key || '')))].sort();
  const releases = [];
  try {
    for (const key of keys) releases.push(await acquire(key));
    return await operation();
  } finally {
    for (const release of releases.reverse()) release();
  }
}
