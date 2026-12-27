import { useEffect, useId, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { openSource as os } from '../data.js';
import { Reveal, Section, SectionHead, ease } from './ui.jsx';

// GitHub's own colours for these states; its green also stays distinct from the site's lime accent.
const KINDS = {
  merged: { label: 'merged', verb: 'merged', color: '#a371f7' },
  open: { label: 'in review', verb: 'opened', color: '#3fb950' },
};
const VISIBLE_ORGS = 10; // the rest sit behind a "more organizations" button

const Stroke = ({ size = 16, children }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const MergeIcon = ({ size }) => (
  <Stroke size={size}><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M6 21V9a9 9 0 0 0 9 9" /></Stroke>
);
const PrIcon = ({ size }) => (
  <Stroke size={size}><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><path d="M6 9v12" /></Stroke>
);
const ArrowIcon = () => (
  <Stroke size={14}><path d="M7 17L17 7M8 7h9v9" /></Stroke>
);
const ChevronIcon = () => (
  <Stroke size={16}><path d="M6 9l6 6 6-6" /></Stroke>
);
const ICONS = { merged: MergeIcon, open: PrIcon };

const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const month = (d) => monthFmt.format(new Date(`${d}T00:00:00Z`));
const pad = (n) => String(n).padStart(2, '0');
// Long repo names (hacktoberfest-2025-frontend) should wrap at separators, not mid-word.
const breakable = (s) => s.split(/(?<=[-_])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
const stars = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));

/* ---------- live data from GitHub ----------
 * Which PRs show up is decided at runtime, so nothing in data.js needs editing:
 *  - only merged and open PRs are fetched (closed-unmerged ones never use up result slots)
 *  - a repo is shown when a GitHub *organization* owns it; personal repos (friends' and
 *    team projects) are hidden unless listed in `os.repos`, and `os.exclude` hides any repo
 *  - `os.repos` also supplies hand-written descriptions; stars and language come from GitHub
 */
const API = 'https://api.github.com';
const META_KEY = 'os-repo-meta-v1'; // per-repo owner type / stars / language, refreshed daily
const META_TTL = 24 * 60 * 60 * 1000;
const LIVE_KEY = 'os-live-v1'; // last successful result, shown first on the next visit

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode / quota */ } },
};

// data.js keys may be typed in any casing; GitHub's casing wins when it is known.
const curated = Object.fromEntries(Object.entries(os.repos).map(([name, m]) => [name.toLowerCase(), { ...m, name }]));
const excluded = new Set((os.exclude ?? []).map((r) => r.toLowerCase()));
const snapshot = { prs: os.prs, repos: os.repos, date: os.snapshot };

const getJson = (url, signal) =>
  fetch(url, { signal, headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`GitHub ${r.status}`))));

async function searchPrs(state, signal) {
  const q = `author:${os.user} type:pr is:${state} -user:${os.user}`;
  const items = [];
  for (let page = 1; page <= 10; page++) { // the search API stops at 1,000 results
    const d = await getJson(`${API}/search/issues?q=${encodeURIComponent(q)}&per_page=100&page=${page}`, signal);
    if (d.incomplete_results) throw new Error('Incomplete GitHub result');
    items.push(...d.items);
    if (d.items.length < 100 || items.length >= d.total_count) break;
  }
  return items;
}

/** Owner type, stars and language per repo, cached for a day so repeat visits stay inside the rate limit. */
async function repoMeta(fullNames, signal) {
  const cache = store.get(META_KEY) ?? {};
  const now = Date.now();
  await Promise.all(fullNames.map(async (full) => {
    const key = full.toLowerCase();
    if (cache[key] && now - cache[key].at < META_TTL) return;
    try {
      const r = await getJson(`${API}/repos/${full}`, signal);
      cache[key] = { at: now, org: r.owner.type === 'Organization', name: r.full_name, about: r.description, stars: r.stargazers_count, lang: r.language };
    } catch (e) {
      if (e.name === 'AbortError') throw e; // otherwise keep any stale entry; resolveRepo decides without it
    }
  }));
  store.set(META_KEY, cache);
  return cache;
}

/** Display metadata for a repo, or null when it should stay hidden. */
function resolveRepo(full, live) {
  const key = full.toLowerCase();
  const c = curated[key];
  const l = live[key];
  if (excluded.has(key) || (!c && !l?.org)) return null; // personal repo, or ownership unknown
  return { name: l?.name ?? c.name, about: c?.about ?? l.about ?? '', stars: l?.stars ?? c?.stars, lang: l?.lang ?? c?.lang };
}

async function fetchLive(signal) {
  const [merged, open] = await Promise.all([searchPrs('merged', signal), searchPrs('open', signal)]);
  const items = [...merged, ...open];
  if (!items.length) throw new Error('Empty GitHub result');

  const fullName = (item) => item.repository_url.split('/repos/')[1];
  const live = await repoMeta([...new Set(items.map(fullName))], signal);
  const repos = {};
  const prs = [];
  for (const item of items) {
    const meta = resolveRepo(fullName(item), live);
    if (!meta) continue;
    repos[meta.name] = meta;
    const mergedAt = item.pull_request?.merged_at;
    prs.push({
      repo: meta.name,
      number: item.number,
      state: mergedAt ? 'merged' : 'open',
      date: (mergedAt || item.created_at).slice(0, 10),
      title: item.title.replace(/\s+/g, ' ').trim(),
    });
  }
  return { prs, repos, date: new Date().toISOString().slice(0, 10) };
}

/** Shows the last result this browser saw (or the data.js snapshot), then swaps in live data from GitHub. */
function usePullRequests() {
  const [data, setData] = useState(() => {
    const saved = store.get(LIVE_KEY);
    const usable = Array.isArray(saved?.prs) && saved.repos && /^\d{4}-\d{2}-\d{2}$/.test(saved.date ?? '');
    return { ...(usable ? saved : snapshot), status: 'syncing' };
  });

  useEffect(() => {
    const ctrl = new AbortController();
    fetchLive(ctrl.signal)
      .then((d) => { store.set(LIVE_KEY, d); setData({ ...d, status: 'live' }); })
      // Rate-limited or offline: keep what is on screen, just say how old it is.
      .catch((e) => { if (e.name !== 'AbortError') setData((s) => ({ ...s, status: 'cached' })); });
    return () => ctrl.abort();
  }, []);

  return data;
}

const groupBy = (list, keyOf) => {
  const groups = new Map();
  list.forEach((item) => groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]));
  return [...groups];
};

const pinnedLast = new Set((os.last ?? []).map((o) => o.toLowerCase()));
const isLast = ({ org }) => pinnedLast.has(org.toLowerCase());
const mostPrs = (a, b) => b.prs.length - a.prs.length;

/** Organizations and the repos inside them, most PRs first. A repo's PRs run merged then open, newest first. */
function groupByOrg(prs) {
  const sorted = [...prs].sort((a, b) =>
    (b.state === 'merged') - (a.state === 'merged') || b.date.localeCompare(a.date) || b.number - a.number);
  return groupBy(sorted, (p) => p.repo.split('/')[0])
    .map(([org, list]) => ({
      org,
      prs: list,
      repos: groupBy(list, (p) => p.repo).map(([repo, own]) => ({ repo, prs: own })).sort(mostPrs),
    }))
    .sort((a, b) => isLast(a) - isLast(b) || mostPrs(a, b));
}

function Avatar({ owner }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-charcoal font-display text-sm font-semibold uppercase text-lime">
      {failed ? (
        owner[0]
      ) : (
        <img
          src={`https://github.com/${owner}.png?size=72`}
          alt=""
          width="36"
          height="36"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      )}
    </span>
  );
}

function PrRow({ p }) {
  const k = KINDS[p.state];
  const Icon = ICONS[p.state];
  return (
    <li>
      <a
        href={`https://github.com/${p.repo}/pull/${p.number}`}
        target="_blank"
        rel="noopener noreferrer"
        className="group flex items-start gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-white/[0.04] focus-visible:-outline-offset-2!"
      >
        <span className="mt-0.5 shrink-0" style={{ color: k.color }}><Icon size={16} /></span>
        <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:justify-between sm:gap-6">
          <span className="block break-words text-sm leading-snug text-white/85 transition-colors group-hover:text-white">{p.title}</span>
          <span className="mt-1 block shrink-0 font-mono text-[11px] text-mute sm:mt-0">
            #{p.number} · {k.verb} {month(p.date)}
          </span>
        </span>
      </a>
    </li>
  );
}

/** The row's headline number for one state. Zero leaves its column blank on wide screens and takes no space on phones. */
function Count({ kind, n, nested }) {
  const Icon = ICONS[kind];
  const width = kind === 'merged' ? 'sm:w-28' : 'sm:w-32';
  if (!n) return <span className={`hidden sm:block ${width}`} />;
  return (
    <span className={`flex items-center gap-1.5 ${width}`} style={{ color: KINDS[kind].color }}>
      <Icon size={nested ? 14 : 16} />
      <span className={`font-display font-semibold tabular-nums ${nested ? 'text-lg' : 'text-2xl'}`}>{n}</span>
      <span className="sr-only font-mono text-[11px] sm:not-sr-only">{KINDS[kind].label}</span>
    </span>
  );
}

/** A clickable row with PR counts that opens to show `children`. `nested` is the project level inside an organization. */
function Disclosure({ title, sub, avatar, prs, nested = false, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const merged = prs.filter((p) => p.state === 'merged').length;
  const Heading = nested ? 'h4' : 'h3';

  return (
    <li className="border-t border-line first:border-t-0">
      <Heading>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((o) => !o)}
          className={`group flex w-full items-center gap-3 px-5 text-left transition-colors hover:bg-white/[0.04] focus-visible:-outline-offset-2! sm:gap-4 sm:px-6 ${nested ? 'py-3 sm:pl-[4.75rem]' : 'py-3.5'}`}
        >
          {avatar}
          <span className="min-w-0 flex-1">
            <span className={`block font-mono transition-colors group-hover:text-lime ${nested ? 'break-words text-[13px]' : 'truncate text-sm'} ${open ? 'text-lime' : 'text-white'}`}>{title}</span>
            {sub && <span className="mt-0.5 block truncate text-xs text-mute">{sub}</span>}
          </span>
          <span className="flex shrink-0 gap-3">
            <Count kind="merged" n={merged} nested={nested} />
            <Count kind="open" n={prs.length - merged} nested={nested} />
          </span>
          <span className="hidden w-14 shrink-0 text-right font-mono text-[11px] tabular-nums text-mute sm:block">
            {prs.length} {prs.length === 1 ? 'PR' : 'PRs'}
          </span>
          <span className={`shrink-0 transition-transform duration-300 group-hover:text-lime ${open ? 'rotate-180 text-lime' : 'text-mute'}`}><ChevronIcon /></span>
        </button>
      </Heading>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={panelId}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.3, ease }}
            className="overflow-hidden"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function RepoRow({ repo, prs, meta = {}, defaultOpen }) {
  // hide tiny star counts: a "★ 1" badge undersells more than it adds
  const facts = [meta.lang, meta.stars >= 10 && `★ ${stars(meta.stars)}`].filter(Boolean).join(' · ');
  return (
    <Disclosure nested title={breakable(repo.split('/')[1])} sub={facts} prs={prs} defaultOpen={defaultOpen}>
      <div className="flex items-baseline justify-between gap-4 px-5 pb-2 text-xs text-mute sm:pl-[4.75rem] sm:pr-6">
        <p className="min-w-0">{meta.about}</p>
        <a
          href={`https://github.com/${repo}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-white transition-colors hover:text-lime"
        >
          View repo <ArrowIcon />
        </a>
      </div>
      {/* capped height: a project with many PRs scrolls in here instead of stretching the page */}
      <ul className="max-h-[26rem] overflow-y-auto px-2 [scrollbar-color:#3a4a7a_transparent] [scrollbar-width:thin] sm:pl-16 sm:pr-3">
        {prs.map((p) => <PrRow key={p.number} p={p} />)}
        {/* fades the cut-off edge to hint at more below; rests under the last PR once scrolled to the end */}
        <li aria-hidden="true" className="pointer-events-none sticky bottom-0 h-8 bg-gradient-to-t from-charcoal to-transparent" />
      </ul>
    </Disclosure>
  );
}

function OrgRow({ org, prs, repos, meta }) {
  return (
    <Disclosure title={org} sub={repos.map(({ repo }) => repo.split('/')[1]).join(', ')} avatar={<Avatar owner={org} />} prs={prs}>
      <ul className="border-t border-line bg-charcoal">
        {/* with a single project there is nothing to choose between, so its PRs show right away */}
        {repos.map((r) => <RepoRow key={r.repo} {...r} meta={meta[r.repo]} defaultOpen={repos.length === 1} />)}
      </ul>
    </Disclosure>
  );
}

function OrgList({ prs, repos }) {
  const [showAll, setShowAll] = useState(false);
  const orgs = groupByOrg(prs);
  const hidden = orgs.length - VISIBLE_ORGS;

  return (
    <article className="overflow-hidden rounded-2xl border border-line bg-panel/80 backdrop-blur-sm">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line bg-charcoal/60 px-5 py-4 font-mono text-[11px] uppercase tracking-[0.16em] text-mute sm:px-6">
        <p><span className="text-white">{orgs.length}</span> {orgs.length === 1 ? 'organization' : 'organizations'}</p>
        <p>Select one to see its projects</p>
      </header>
      <ul>
        {(showAll ? orgs : orgs.slice(0, VISIBLE_ORGS)).map((o) => <OrgRow key={o.org} {...o} meta={repos} />)}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((a) => !a)}
          className="w-full border-t border-line px-5 py-4 text-left font-mono text-[11px] uppercase tracking-[0.16em] text-mute transition-colors hover:text-lime focus-visible:-outline-offset-2! sm:px-6"
        >
          {showAll ? '− Show fewer' : `+ ${hidden} more ${hidden === 1 ? 'organization' : 'organizations'}`}
        </button>
      )}
    </article>
  );
}

const STATUS = {
  syncing: () => ({ text: 'Syncing with GitHub…', dot: 'bg-mute' }),
  live: () => ({ text: 'Live from GitHub', dot: 'live-dot bg-lime' }),
  cached: (date) => ({ text: `Snapshot · ${month(date)}`, dot: 'bg-mute' }),
};

function Stat({ n, label, color }) {
  return (
    <div className="bg-panel px-5 py-5 sm:px-6">
      <p className="font-display text-3xl font-semibold tabular-nums" style={{ color }}>{pad(n)}</p>
      <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.18em] text-mute">{label}</p>
    </div>
  );
}

export default function OpenSource() {
  const { prs, repos, date, status } = usePullRequests();
  const merged = prs.filter((p) => p.state === 'merged');
  const open = prs.filter((p) => p.state === 'open');
  const repoCount = new Set(prs.map((p) => p.repo)).size;
  const s = STATUS[status](date);

  return (
    <Section id="open-source">
      <SectionHead
        index="04.00"
        tag="OPEN_SOURCE"
        title="Contributing upstream"
        sub="Pull requests to open-source projects I don’t own: what has landed, and what is with maintainers for review."
      />

      <Reveal>
        <div className="mb-8 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-4">
          <Stat n={merged.length} label="PRs merged" color={KINDS.merged.color} />
          <Stat n={open.length} label="In review" color={KINDS.open.color} />
          <Stat n={repoCount} label="Repositories" />
          <a
            href={`https://github.com/${os.user}`}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex flex-col justify-center bg-panel px-5 py-5 transition-colors hover:bg-charcoal sm:px-6"
          >
            <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-mute" aria-live="polite">
              <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} /> {s.text}
            </span>
            <span className="mt-2 flex items-center gap-1.5 font-mono text-sm text-white transition-colors group-hover:text-lime">
              @{os.user} <ArrowIcon />
            </span>
          </a>
        </div>
      </Reveal>

      <Reveal><OrgList prs={prs} repos={repos} /></Reveal>
    </Section>
  );
}
