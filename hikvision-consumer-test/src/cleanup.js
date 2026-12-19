'use strict';
// Deletes expired objects only under the dedicated consumer prefix. It never deletes Firestore data.
async function cleanupExpiredImages({ bucket, now = new Date(), dryRun = true, logger = console }) {
  const [files] = await bucket.getFiles({ prefix: 'hikvision-checkins/' });
  const expired = [];
  for (const file of files) {
    const [meta] = await file.getMetadata();
    const expiresAt = meta.metadata?.expiresAt;
    if (expiresAt && new Date(expiresAt) <= now) expired.push(file);
  }
  if (!dryRun) for (const file of expired) await file.delete({ ignoreNotFound: true });
  logger.info?.({ event: 'image_cleanup', dryRun, matched: expired.length, deleted: dryRun ? 0 : expired.length });
  return { matched: expired.length, deleted: dryRun ? 0 : expired.length };
}
module.exports = { cleanupExpiredImages };
