/**
 * Theme sources: resolve the user's `theme` option to theme CSS.
 *
 * Accepted forms, in order:
 *   - a local path        ./themes/My Theme   (directory with theme.css, or a .css file)
 *   - a URL               https://…/theme.css
 *   - a GitHub repo       kepano/obsidian-minimal
 *   - a pre-3.0 id        tokyo-night, catppuccin.frappe  (+ its Style Settings preset)
 *   - a community name    Tokyo Night                     (Obsidian's theme registry)
 *   - `default`           Obsidian's built-in theme (no theme CSS)
 *
 * Community themes (names, pre-3.0 ids, and repos) come from the Obsidian
 * theme archive (github.com/saberzero1/obsidian-theme-archive), which keeps
 * every version of every theme as published, also once a theme is delisted,
 * renamed, or its repository is gone. Its index names each theme's versions;
 * a version's files never change, and are checked against the archive's hashes.
 *
 * Themes the archive lacks (or all, with `archive: false`, or when it can't be
 * reached) are downloaded the way Obsidian installs them: the theme's
 * manifest at HEAD gives its version; theme.css comes from that GitHub release,
 * falling back to the default branch, then `obsidian.css` (pre-1.0 themes), as Obsidian does.
 * Everything is cached in .quartz-cache/quartz-themes, so rebuilds and offline
 * builds work; cached registry/manifest data is refreshed after `cacheTtl`.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LEGACY_THEMES } from "../generated/legacy-themes";

const REGISTRY_URL =
  "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-css-themes.json";
export const ARCHIVE_URL =
  "https://raw.githubusercontent.com/saberzero1/obsidian-theme-archive/master";
/** The archive's index.json schema this reads. */
const ARCHIVE_SCHEMA = 1;
const DAY = 24 * 60 * 60 * 1000;
/** Names for Obsidian's own theme (`default` was its pre-3.0 id). */
const BUILT_IN = new Set(["default", "obsidian", "obsidian default"]);

export interface CommunityTheme {
  name: string;
  author?: string;
  repo: string;
  modes?: ("dark" | "light")[];
  legacy?: boolean;
}

export interface ResolvedTheme {
  /** Display name. */
  name: string;
  css: string;
  /** Modes the theme supports, when known. */
  modes?: ("dark" | "light")[];
  /** Style Settings preset implied by the theme id (pre-3.0 variants). */
  styleSettings?: Record<string, unknown>;
  /** Where the CSS came from, for logs. */
  source: string;
  version?: string;
  /** Something the build log should say about the theme (a delisted theme, …). */
  notice?: string;
}

/** A theme in the archive's index.json (schema 1). */
interface ArchiveTheme {
  name: string;
  /** Every name it was listed under, oldest first (only when renamed). */
  names?: string[];
  repo: string;
  repos?: string[];
  status: "listed" | "delisted" | "removed" | "unlisted";
  repo_gone?: boolean;
  /** The version Obsidian installs from its current repository (kept once the repository is gone). */
  latest?: string;
  modes?: ("dark" | "light")[];
  /** By version number, which isn't always their order (a theme can start over at 0.1.0). */
  versions: { version: string; css: string; date?: string }[];
}
interface ArchiveIndex {
  schema: number;
  themes: Record<string, ArchiveTheme>;
}

export interface SourceOptions {
  /** Cache directory. Default: .quartz-cache/quartz-themes (relative to cwd). */
  cacheDir?: string;
  /** Refresh cached registry/manifest data after this many ms. Default: 1 day. */
  cacheTtl?: number;
  /** Pin a community theme to a version (archived, or a GitHub release). */
  version?: string;
  /** Theme archive base URL; `false`: authors' repositories only. Default: ARCHIVE_URL. */
  archive?: string | false;
  /** Injected for tests. */
  fetch?: typeof fetch;
  log?: (msg: string) => void;
}

class Cache {
  constructor(
    readonly dir: string,
    readonly ttl: number,
  ) {}
  private file(key: string) {
    return path.join(this.dir, key.replace(/[^\w.@-]+/g, "_"));
  }
  read(key: string, maxAge = Infinity): string | undefined {
    const f = this.file(key);
    try {
      if (Date.now() - fs.statSync(f).mtimeMs > maxAge) return undefined;
      return fs.readFileSync(f, "utf8");
    } catch {
      return undefined;
    }
  }
  write(key: string, value: string) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file(key), value);
  }
}

async function getBytes(
  f: typeof fetch,
  url: string,
): Promise<Buffer | undefined> {
  try {
    const res = await f(url, {
      signal: AbortSignal.timeout(20_000),
      headers: { "user-agent": "quartz-themes" },
    });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : undefined;
  } catch {
    return undefined;
  }
}

async function get(f: typeof fetch, url: string): Promise<string | undefined> {
  try {
    const res = await f(url, {
      signal: AbortSignal.timeout(20_000),
      headers: { "user-agent": "quartz-themes" },
    });
    return res.ok ? await res.text() : undefined;
  } catch {
    return undefined;
  }
}

/** Fetch with cache: fresh cache → network → stale cache. */
async function cached(
  cache: Cache,
  f: typeof fetch,
  key: string,
  url: string,
  maxAge: number,
): Promise<string | undefined> {
  const fresh = cache.read(key, maxAge);
  if (fresh !== undefined) return fresh;
  const body = await get(f, url);
  if (body !== undefined) {
    cache.write(key, body);
    return body;
  }
  return cache.read(key); // offline: any cached copy
}

export const slugify = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export async function getRegistry(
  opts: SourceOptions = {},
): Promise<CommunityTheme[]> {
  const cache = new Cache(
    opts.cacheDir ?? path.resolve(".quartz-cache/quartz-themes"),
    opts.cacheTtl ?? DAY,
  );
  const body = await cached(
    cache,
    opts.fetch ?? fetch,
    "community-css-themes.json",
    REGISTRY_URL,
    cache.ttl,
  );
  if (!body)
    throw new Error(
      "could not load Obsidian's community theme registry (offline and no cached copy)",
    );
  return JSON.parse(body) as CommunityTheme[];
}

async function fetchCommunityTheme(
  entry: CommunityTheme,
  opts: SourceOptions,
  cache: Cache,
): Promise<ResolvedTheme> {
  const f = opts.fetch ?? fetch;
  const raw = (file: string) =>
    `https://raw.githubusercontent.com/${entry.repo}/HEAD/${file}`;
  let version = opts.version;
  if (!version) {
    const manifest = await cached(
      cache,
      f,
      `${entry.repo}@HEAD.manifest.json`,
      raw("manifest.json"),
      cache.ttl,
    );
    try {
      version = manifest
        ? (JSON.parse(manifest) as { version?: string }).version
        : undefined;
    } catch {
      version = undefined;
    }
  }
  const tryUrls: [string, string][] = [];
  if (version)
    tryUrls.push([
      `${entry.repo}@${version}.theme.css`,
      `https://github.com/${entry.repo}/releases/download/${version}/theme.css`,
    ]);
  // The default branch moves, so it is cached under the manifest version (or refreshed by ttl).
  tryUrls.push([
    `${entry.repo}@HEAD${version ? `-${version}` : ""}.theme.css`,
    raw("theme.css"),
  ]);
  // Like Obsidian: themes without a theme.css (pre-1.0, or unflagged in the
  // registry) ship an obsidian.css.
  tryUrls.push([`${entry.repo}@HEAD.obsidian.css`, raw("obsidian.css")]);

  for (const [key, url] of tryUrls) {
    // Release assets are immutable: cache forever. HEAD files: honour the ttl.
    const css = await cached(
      cache,
      f,
      key,
      url,
      key.includes("@HEAD") && !version ? cache.ttl : Infinity,
    );
    if (css && css.trim())
      return {
        name: entry.name,
        css,
        modes: entry.modes,
        source: url,
        version,
      };
  }
  throw new Error(
    `could not download theme "${entry.name}" from github.com/${entry.repo} (offline and not cached?)`,
  );
}

async function getArchive(
  opts: SourceOptions,
  cache: Cache,
): Promise<{ base: string; index: ArchiveIndex } | undefined> {
  if (opts.archive === false) return undefined;
  const base = (opts.archive ?? ARCHIVE_URL).replace(/\/+$/, "");
  const body = await cached(
    cache,
    opts.fetch ?? fetch,
    `archive-${base}-index.json`,
    `${base}/index.json`,
    cache.ttl,
  );
  if (!body) return undefined;
  try {
    const index = JSON.parse(body) as ArchiveIndex;
    if (index.schema !== ARCHIVE_SCHEMA || !index.themes) return undefined;
    return { base, index };
  } catch {
    return undefined;
  }
}

const namesOf = (t: ArchiveTheme) => t.names ?? [t.name];

/**
 * The archived theme for a name or repo. A theme's current name or repo wins
 * over one it had before (a name can pass to another theme), then a listed theme.
 */
function findArchived(
  index: ArchiveIndex,
  by: { name?: string; repo?: string },
): [string, ArchiveTheme] | undefined {
  const entries = Object.entries(index.themes);
  const lower = (s: string) => s.toLowerCase();
  const tests: ((id: string, t: ArchiveTheme) => boolean)[] = [];
  if (by.repo) {
    const r = lower(by.repo);
    tests.push(
      (_, t) => lower(t.repo) === r,
      (_, t) => (t.repos ?? []).some((x) => lower(x) === r),
    );
  }
  if (by.name) {
    const n = by.name;
    const slug = slugify(n);
    tests.push(
      (_, t) => t.name === n,
      (_, t) => lower(t.name) === lower(n),
      (_, t) => namesOf(t).some((x) => lower(x) === lower(n)),
      (id) => id === slug,
      (_, t) => namesOf(t).some((x) => slugify(x) === slug),
      // Pre-3.0 ids of themes listed under their repository's name (`obsidian_vibrant`).
      (_, t) =>
        [t.repo, ...(t.repos ?? [])].some(
          (r) => lower(r.split("/")[1] ?? "") === lower(n),
        ),
    );
  }
  for (const test of tests) {
    const hits = entries.filter(([id, t]) => test(id, t) && t.versions?.length);
    if (hits.length)
      return hits.find(([, t]) => t.status === "listed") ?? hits[0];
  }
  return undefined;
}

const sha256 = (s: Buffer) => createHash("sha256").update(s).digest("hex");

/** A version's stylesheet: cached for good once it matches the archive's hash. */
async function fetchArchived(
  archive: { base: string; index: ArchiveIndex },
  [id, theme]: [string, ArchiveTheme],
  opts: SourceOptions,
  cache: Cache,
): Promise<ResolvedTheme | undefined> {
  const f = opts.fetch ?? fetch;
  // The version Obsidian installs: its manifest's, while the repository is
  // there (the same request and cache as a download from it). A version the
  // archive doesn't have yet comes from the repository. Without a manifest:
  // the archive's newest version.
  // The archive's `latest` says so without a request to the repository.
  let wanted =
    opts.version ??
    (theme.latest && theme.versions.some((x) => x.version === theme.latest)
      ? theme.latest
      : undefined);
  if (!wanted && !theme.repo_gone) {
    const manifest = await cached(
      cache,
      f,
      `${theme.repo}@HEAD.manifest.json`,
      `https://raw.githubusercontent.com/${theme.repo}/HEAD/manifest.json`,
      cache.ttl,
    );
    try {
      wanted = manifest
        ? (JSON.parse(manifest) as { version?: string }).version
        : undefined;
    } catch {
      wanted = undefined;
    }
  }
  const v = wanted
    ? theme.versions.find((x) => x.version === wanted)
    : theme.versions.reduce((a, b) =>
        (b.date ?? "") >= (a.date ?? "") ? b : a,
      );
  if (!v) return undefined;
  const dir = `${archive.base}/themes/${encodeURIComponent(id)}/${encodeURIComponent(v.version)}`;
  const url = `${dir}/${v.css}`;
  const key = `archive-${id}@${v.version}.${v.css}`;
  let css = cache.read(key);
  if (css === undefined) {
    const bytes = await getBytes(f, url);
    if (bytes === undefined) return undefined;
    const meta = await get(f, `${dir}/archive.json`);
    let expected: string | undefined;
    try {
      expected = meta
        ? (JSON.parse(meta) as { files?: Record<string, string> }).files?.[
            v.css
          ]
        : undefined;
    } catch {
      expected = undefined;
    }
    if (expected && sha256(bytes) !== expected) return undefined;
    css = new TextDecoder().decode(bytes);
    cache.write(key, css);
  }
  if (!css.trim()) return undefined;
  const dropped =
    theme.status === "listed"
      ? undefined
      : theme.status === "unlisted"
        ? "was submitted to Obsidian's community themes but never listed"
        : theme.status === "removed"
          ? "was removed from Obsidian's community themes"
          : "is no longer in Obsidian's community themes";
  return {
    name: theme.name,
    css,
    modes: theme.modes,
    source: url,
    version: v.version,
    notice: dropped
      ? `"${theme.name}" ${dropped}; using its archived copy (${v.version}) from the Obsidian theme archive.`
      : undefined,
  };
}

function closest(input: string, names: string[], n = 3): string[] {
  const a = slugify(input);
  const dist = (b: string) => {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [
      i,
      ...Array(b.length).fill(0),
    ]);
    for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        dp[i]![j] = Math.min(
          dp[i - 1]![j]! + 1,
          dp[i]![j - 1]! + 1,
          dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
    return dp[a.length]![b.length]!;
  };
  return names
    .map((name) => [name, dist(slugify(name))] as const)
    .sort((x, y) => x[1] - y[1])
    .slice(0, n)
    .map(([name]) => name);
}

export async function resolveTheme(
  spec: string,
  opts: SourceOptions = {},
): Promise<ResolvedTheme> {
  const cache = new Cache(
    opts.cacheDir ?? path.resolve(".quartz-cache/quartz-themes"),
    opts.cacheTtl ?? DAY,
  );
  const trimmed = spec.trim();

  // Obsidian's built-in theme: app.css only. Checked first, so it works offline.
  if (BUILT_IN.has(trimmed.toLowerCase()))
    return {
      name: "Obsidian default",
      css: "",
      modes: ["dark", "light"],
      source: "built-in",
    };

  // URL (before local paths: a URL can end in .css too)
  if (/^https?:\/\//.test(trimmed)) {
    const css = await cached(
      cache,
      opts.fetch ?? fetch,
      `url-${trimmed}`,
      trimmed,
      cache.ttl,
    );
    if (!css) throw new Error(`could not download theme from ${trimmed}`);
    return { name: trimmed, css, source: trimmed };
  }

  // Local path
  const local = path.resolve(trimmed);
  // Explicit paths only, so a theme name never collides with a folder in cwd.
  if (
    /^(\.{1,2}[\\/]|\/|~|[A-Za-z]:[\\/])/.test(trimmed) ||
    trimmed.endsWith(".css")
  ) {
    const file =
      fs.existsSync(local) && fs.statSync(local).isDirectory()
        ? path.join(local, "theme.css")
        : local;
    if (!fs.existsSync(file)) throw new Error(`theme file not found: ${file}`);
    let name = path.basename(path.dirname(file));
    try {
      name =
        (
          JSON.parse(
            fs.readFileSync(
              path.join(path.dirname(file), "manifest.json"),
              "utf8",
            ),
          ) as { name?: string }
        ).name ?? name;
    } catch {
      /* no manifest */
    }
    return { name, css: fs.readFileSync(file, "utf8"), source: file };
  }

  const archive = await getArchive(opts, cache);
  const isRepo = /^[\w.-]+\/[\w.-]+$/.test(trimmed);
  // Pre-3.0 id → name + preset
  const legacy = isRepo ? undefined : LEGACY_THEMES[trimmed.toLowerCase()];
  const name = legacy?.name ?? trimmed;
  const withLegacy = (theme: ResolvedTheme): ResolvedTheme => ({
    ...theme,
    modes: theme.modes ?? (legacy?.modes as ResolvedTheme["modes"]),
    styleSettings: legacy?.styleSettings,
  });

  // Obsidian's registry names the theme a name stands for now (names pass
  // between themes); without it, the archive's names do.
  const registry = await getRegistry(opts).catch((e: unknown) => {
    if (archive) return [] as CommunityTheme[];
    throw e;
  });
  const findInRegistry = () =>
    registry.find((t) => t.name === name) ??
    registry.find((t) => t.name.toLowerCase() === name.toLowerCase()) ??
    registry.find((t) => slugify(t.name) === slugify(name));
  const listed = isRepo ? undefined : findInRegistry();

  const archived =
    archive &&
    (isRepo
      ? findArchived(archive.index, { repo: trimmed })
      : ((listed && findArchived(archive.index, { repo: listed.repo })) ??
        findArchived(archive.index, { name })));
  if (archive && archived) {
    const theme = await fetchArchived(archive, archived, opts, cache);
    if (theme)
      return withLegacy(listed ? { ...theme, name: listed.name } : theme);
  }

  // Not archived (or unreachable): from the theme's repository.

  // GitHub repo
  if (isRepo) {
    const entry = registry.find(
      (t) => t.repo.toLowerCase() === trimmed.toLowerCase(),
    ) ?? {
      name: archived?.[1].name ?? trimmed,
      repo: archived?.[1].repo ?? trimmed,
    };
    return fetchCommunityTheme(entry, opts, cache);
  }

  const entry =
    listed ??
    (archived && {
      name: archived[1].name,
      repo: archived[1].repo,
      modes: archived[1].modes,
    });
  if (!entry) {
    const hint = closest(trimmed, [
      ...new Set([
        ...registry.map((t) => t.name),
        ...Object.values(archive?.index.themes ?? {}).map((t) => t.name),
      ]),
    ]);
    throw new Error(
      `theme "${trimmed}" is not in Obsidian's community theme registry` +
        (archive ? " or the Obsidian theme archive" : "") +
        (legacy
          ? ` (it was "${legacy.name}", which may have been removed or renamed)`
          : "") +
        `. Did you mean: ${hint.map((h) => `"${h}"`).join(", ")}? ` +
        `A theme outside the registry can be used by GitHub repo ("owner/repo"), URL, or local path.`,
    );
  }
  return withLegacy(await fetchCommunityTheme(entry, opts, cache));
}

/** Snippets: local paths or URLs. */
export async function resolveSnippet(
  spec: string,
  opts: SourceOptions = {},
): Promise<string> {
  if (/^https?:\/\//.test(spec)) {
    const cache = new Cache(
      opts.cacheDir ?? path.resolve(".quartz-cache/quartz-themes"),
      opts.cacheTtl ?? DAY,
    );
    const css = await cached(
      cache,
      opts.fetch ?? fetch,
      `url-${spec}`,
      spec,
      cache.ttl,
    );
    if (!css) throw new Error(`could not download snippet ${spec}`);
    return css;
  }
  return fs.readFileSync(path.resolve(spec), "utf8");
}
