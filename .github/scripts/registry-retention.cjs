const TAGGED_VERSIONS_TO_KEEP = 5
const MAX_DELETIONS = 50

module.exports = async function pruneRegistry({ github, context, core }) {
  const { owner, repo } = context.repo
  const ownerType = context.payload.repository?.owner?.type
  if (ownerType !== 'User' && ownerType !== 'Organization') {
    throw new Error('Cannot determine the GHCR package owner type from the repository event.')
  }
  const namespace = ownerType === 'Organization' ? 'orgs' : 'users'
  const versionsRoute = `/${namespace}/{owner}/packages/container/{package_name}/versions`
  const scope = { owner, package_name: repo.toLowerCase() }
  let versions
  try {
    versions = await github.paginate(`GET ${versionsRoute}`, { ...scope, per_page: 100 })
  } catch (error) {
    if (error.status !== 404) throw error
    throw new Error(`GHCR package ${owner}/${scope.package_name} is unavailable. Publish the first image or check the repository's access in package settings.`, { cause: error })
  }

  const ordered = versions.map(version => {
    const tags = version.metadata?.container?.tags
    const created = Date.parse(version.created_at)
    if (!Number.isSafeInteger(version.id) || version.id < 1 || !Array.isArray(tags) ||
        tags.some(tag => typeof tag !== 'string' || tag.length === 0) || !Number.isFinite(created)) {
      throw new Error(`Invalid GHCR version metadata for version ${version.id}. Cleanup stopped before deleting anything.`)
    }
    return { id: version.id, tags, created }
  }).sort((a, b) => b.created - a.created || b.id - a.id)

  const tagged = ordered.filter(version => version.tags.length > 0)
  const untagged = ordered.filter(version => version.tags.length === 0)
  const candidates = [...tagged.slice(TAGGED_VERSIONS_TO_KEEP), ...untagged]
  const batch = candidates.slice(0, MAX_DELETIONS)
  core.info(`Found ${tagged.length} tagged and ${untagged.length} untagged versions. Deleting ${batch.length} of ${candidates.length} eligible versions.`)
  for (const { id, tags } of batch) {
    core.info(`Deleting package version ${id} (${tags.join(', ') || 'untagged'}).`)
    await github.request(`DELETE ${versionsRoute}/{version_id}`, { ...scope, version_id: id })
  }
}
