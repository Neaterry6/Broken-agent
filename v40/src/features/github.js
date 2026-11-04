// features/github.js — push a set of {name, code} files to a GitHub repo as one
// clean commit, using the Git Data API (blobs are inlined via `content`, so this
// works for a whole nested project in a single round of calls, no local git needed).
const axios = require('axios');

function parseRepoUrl(input) {
  const s = String(input || '').trim();
  // Accepts: https://github.com/owner/repo(.git), git@github.com:owner/repo.git, or "owner/repo"
  let m = s.match(/github\.com[:/]+([^/]+)\/([^/#?]+?)(\.git)?$/i) || s.match(/github\.com[:/]+([^/]+)\/([^/#?]+?)(\.git)?[/#?]/i);
  if (!m) m = s.match(/^([^/\s]+)\/([^/\s]+?)(\.git)?$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/i, '') };
}

function client(token) {
  return axios.create({
    baseURL: 'https://api.github.com',
    timeout: 30000,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'wa-agent',
    },
  });
}

/**
 * Pushes `files` (array of {name, code}) to `branch` (defaults to the repo's default
 * branch) as ONE commit. Creates the repo's initial commit too if the branch is empty.
 */
async function pushFiles({ repoUrl, token, files, branch, commitMessage }) {
  const parsed = parseRepoUrl(repoUrl);
  if (!parsed) throw new Error('Could not parse that as a GitHub repo (expected a github.com URL or "owner/repo").');
  if (!token) throw new Error('No access token provided.');
  if (!files || !files.length) throw new Error('No files to push.');

  const { owner, repo } = parsed;
  const api = client(token);

  // 1. resolve repo + default branch
  const repoInfo = await api.get(`/repos/${owner}/${repo}`).catch((e) => {
    throw new Error(`Repo not found or no access (${e.response?.status || e.message}). Check the URL and that the token has 'repo' scope.`);
  });
  const targetBranch = branch || repoInfo.data.default_branch || 'main';

  // 2. try to resolve the branch ref; if it doesn't exist yet, we'll create it after the first commit
  let baseCommitSha = null;
  let baseTreeSha = null;
  try {
    const ref = await api.get(`/repos/${owner}/${repo}/git/ref/heads/${targetBranch}`);
    baseCommitSha = ref.data.object.sha;
    const commit = await api.get(`/repos/${owner}/${repo}/git/commits/${baseCommitSha}`);
    baseTreeSha = commit.data.tree.sha;
  } catch (e) {
    if (e.response?.status !== 404) throw new Error(`Failed to read branch: ${e.response?.data?.message || e.message}`);
    // branch/ref doesn't exist yet — will create it below
  }

  // 3. build a tree with inline content (no separate blob calls needed for text files)
  const treeEntries = files.map((f) => ({
    path: f.name,
    mode: '100644',
    type: 'blob',
    content: f.code,
  }));
  const treeResp = await api.post(`/repos/${owner}/${repo}/git/trees`, {
    tree: treeEntries,
    base_tree: baseTreeSha || undefined,
  });

  // 4. create the commit
  const commitResp = await api.post(`/repos/${owner}/${repo}/git/commits`, {
    message: commitMessage || 'Add project files via wa-agent',
    tree: treeResp.data.sha,
    parents: baseCommitSha ? [baseCommitSha] : [],
  });

  // 5. point the branch at the new commit (create the ref if it didn't exist)
  if (baseCommitSha) {
    await api.patch(`/repos/${owner}/${repo}/git/refs/heads/${targetBranch}`, {
      sha: commitResp.data.sha,
      force: false,
    });
  } else {
    await api.post(`/repos/${owner}/${repo}/git/refs`, {
      ref: `refs/heads/${targetBranch}`,
      sha: commitResp.data.sha,
    });
  }

  return {
    owner,
    repo,
    branch: targetBranch,
    commitSha: commitResp.data.sha,
    commitUrl: `https://github.com/${owner}/${repo}/commit/${commitResp.data.sha}`,
    filesPushed: files.length,
  };
}

module.exports = { parseRepoUrl, pushFiles };
