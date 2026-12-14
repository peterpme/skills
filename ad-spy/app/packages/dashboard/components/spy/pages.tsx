"use client";

// Landing pages: every page competitor ads send traffic to. A full-page screenshot per page and
// Gemini's read of its layout, offer, CTA, proof and how well it keeps the ads' promise, plus one
// Sonnet write-up across all pages ("market takeaways").
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Avatar, Chips, meter, MiniMedia, Platform } from "./bits";
import { ago, dateLabel } from "./format";
import { CloseIcon, ExternalIcon, SparkIcon, StarIcon } from "./icons";
import type { AdCard, Brand, CountRow, LandingCard, LandingDetail, LandingOverview, LandingReport } from "./types";

const SORTS: [string, string][] = [
  ["", "Most active ads"],
  ["ads", "Most ads"],
  ["score", "Highest score"],
  ["match", "Weakest message match"],
  ["newest", "Newest"],
];

function cap(value: string | null | undefined): string {
  return value ? value[0].toUpperCase() + value.slice(1) : "";
}

export function Score({ value, label }: { value: number | null | undefined; label?: string }) {
  if (value == null) return null;
  return <span className={`score ${value >= 70 ? "hi" : value >= 45 ? "mid" : "lo"}`} title={label}>{value}</span>;
}

function bars(rows: CountRow[]) {
  if (!rows.length) return <div className="muted analyzing">Waiting for analysis…</div>;
  const max = Math.max(1, ...rows.map((row) => row.n));
  return rows.slice(0, 7).map((row) => (
    <div className="r" key={row.k}>
      <span className="lbl">{row.k}</span>
      <span className="track"><i className={meter(row.n / max)} /></span>
      <span className="n">{row.n}</span>
    </div>
  ));
}

function Report({ report, done, onWrite }: { report: LandingReport | null; done: number; onWrite: () => void }) {
  const button = (label: string) => (
    <button className="btn btn-outline btn-xs" type="button" disabled={!done} onClick={onWrite}><SparkIcon />{label}</button>
  );
  if (!report) {
    if (!done) return null;
    return (
      <div className="card tk row">
        <b>Market takeaways</b>
        <span className="muted">One read across every page: patterns, standouts, white space, a playbook.</span>
        <div className="grow" />
        {button("Write takeaways")}
      </div>
    );
  }
  if (report.status === "running") {
    return (
      <div className="card tk row">
        <span className="typing"><i /><i /><i /></span>
        <span className="muted">Reading every landing page and writing the market takeaways…</span>
      </div>
    );
  }
  if (report.status === "error") {
    return <div className="card tk"><div className="badge badge-destructive wrap-badge">{report.error}</div><div className="mt12">{button("Try again")}</div></div>;
  }
  const content = report.content || {};
  const stale = done > report.pages;
  return (
    <div className="card tk">
      <div className="sh flush">
        <h3>Market takeaways</h3>
        <span className="muted tk-meta">{report.pages} pages · {ago(report.createdAt)}{stale ? ` · ${done - report.pages} new since` : ""}</span>
        <div className="grow" />
        {button(stale ? "Update takeaways" : "Rewrite")}
      </div>
      {content.overview ? <p className="ov">{content.overview}</p> : null}
      <div className="tk-cols">
        <div>
          <h4>Patterns</h4>
          {(content.patterns || []).map((item, index) => (
            <div className="pat" key={`${item.title}-${index}`}>
              <b>{item.title}</b>{item.detail}{item.brands?.length ? <span className="muted"> ({item.brands.join(", ")})</span> : null}
            </div>
          ))}
        </div>
        <div>
          <h4>Playbook for our pages</h4>
          <ul>{(content.playbook || []).map((item) => <li key={item}>{item}</li>)}</ul>
          {content.white_space?.length ? (
            <>
              <h4 className="mt16">White space: no competitor does this</h4>
              <ul>{content.white_space.map((item) => <li key={item}>{item}</li>)}</ul>
            </>
          ) : null}
        </div>
      </div>
      <details>
        <summary>Standouts and brand-by-brand</summary>
        <div className="tk-cols mt12">
          <div>
            <h4>Standout pages</h4>
            {(content.standouts || []).map((item, index) => (
              <div className="pat" key={`${item.url}-${index}`}><b>{item.brand}</b><span className="muted mono-sm">{item.url}</span><br />{item.why}</div>
            ))}
          </div>
          <div>
            <h4>By brand</h4>
            {(content.by_brand || []).map((item) => <div className="pat" key={item.brand}><b>{item.brand}</b>{item.summary}</div>)}
          </div>
        </div>
      </details>
    </div>
  );
}

function PageCard({ page, onOpen }: { page: LandingCard; onOpen: (id: number) => void }) {
  const off = page.ads - page.activeAds;
  return (
    <div className="lp" onClick={() => onOpen(page.id)}>
      <div className="hd">
        <Avatar logo={page.logo} name={page.brand} size="md" />
        <span className="bn">{page.brand}</span>
        <span className="dom">{page.domain}</span>
        {page.platforms.map((platform) => <Platform id={platform} key={platform} />)}
      </div>
      <div className="shot">
        {page.shot ? <img loading="lazy" decoding="async" src={page.shot} alt="" /> : (
          <div className="ph">
            {page.status === "error" ? `Failed: ${(page.error || "").slice(0, 90)}` : page.status === "done" ? "No screenshot" : <><span className="spin" />Taking screenshot…</>}
          </div>
        )}
      </div>
      <div className="bd">
        {page.headline || page.title ? <div className="hl">{page.headline || page.title}</div> : null}
        <div className="path">{page.path || "/"}</div>
        {page.cta ? <div className="cta">{page.cta}</div> : null}
      </div>
      <div className="ft">
        {page.type ? <span className="badge badge-secondary cap">{page.type}</span> : null}
        <span className={`badge ${page.activeAds ? "badge-live" : "badge-off"}`}>
          {page.activeAds ? <><span className="dot" />{page.activeAds} active</> : null}
          {page.activeAds && off > 0 ? " · " : ""}
          {off > 0 ? `${off} off` : ""} ad{page.ads === 1 ? "" : "s"}
        </span>
        <div className="grow" />
        <Score value={page.match} label="Ad → page message match" />
        <Score value={page.score} label="Conversion score" />
      </div>
    </div>
  );
}

export function Pages({
  brands,
  paused,
  onOpen,
  onToast,
}: {
  brands: Brand[];
  paused: boolean;
  onOpen: (id: number) => void;
  onToast: (message: string) => void;
}) {
  const [brand, setBrand] = useState("");
  const [type, setType] = useState("");
  const [sort, setSort] = useState("");
  const [data, setData] = useState<LandingOverview | null>(null);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const id = ++ticket.current;
    const params = new URLSearchParams();
    if (brand) params.set("brand", brand);
    if (type) params.set("type", type);
    if (sort) params.set("sort", sort);
    const next = await api<LandingOverview>(`/api/pages?${params}`);
    if (id === ticket.current) setData(next);
  }, [brand, type, sort]);

  useEffect(() => {
    load().catch((error: Error) => onToast(error.message));
  }, [load, onToast]);

  // While pages are being analyzed or the takeaways are being written, refresh every 6 s; else
  // every 30 s, so pages the worker finds after the tab opened still show up.
  // Not while a drawer is open: the grid behind it would jump.
  const busy = Boolean(data && (data.stats.queued || data.running || data.report?.status === "running"));
  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => { load().catch(() => {}); }, busy ? 6000 : 30000);
    return () => clearInterval(timer);
  }, [busy, paused, load]);

  async function retry() {
    const result = await api<{ queued: number }>("/api/pages/retry", { method: "POST" });
    onToast(`Queued ${result.queued} pages`);
    await load();
  }

  async function writeReport() {
    await api("/api/pages/report", { method: "POST" });
    onToast("Writing takeaways…");
    setTimeout(() => { load().catch(() => {}); }, 800);
  }

  const stats = data?.stats;
  const types = [...new Set([...(stats?.types || []).map((row) => row.k), ...(type ? [type] : [])])];
  return (
    <>
      <div className="topbar">
        <h1>Landing pages</h1>
        <div className="grow" />
        <select className="top-select" value={brand} onChange={(event) => setBrand(event.target.value)}>
          <option value="">All competitors</option>
          {brands.map((item) => <option key={item.id} value={String(item.id)}>{item.name}</option>)}
        </select>
        <select className="top-select" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">All page types</option>
          {types.map((value) => <option key={value} value={value}>{cap(value)}</option>)}
        </select>
        <select className="top-select" value={sort} onChange={(event) => setSort(event.target.value)}>
          {SORTS.map(([value, label]) => <option key={value || "default"} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="scroll">
        <div className="wrap">
          {!data || !stats ? <span className="spin" /> : (
            <>
              <div className="desc lp-intro">
                Every page competitor ads send traffic to. Each one gets a full-page screenshot and a read of its layout, offer, CTA, proof and how well it matches the ads.{" "}
                {stats.adsLinked} of {stats.adsTotal} ads link to a page{stats.adsNoLink ? ` (${stats.adsNoLink} have no link, e.g. lead forms)` : ""}.
                {stats.queued ? <span className="badge badge-brand ml4"><span className="spin" />Analyzing {stats.queued} page{stats.queued === 1 ? "" : "s"}</span> : null}
                {stats.errors ? <button className="btn btn-outline btn-xs ml4" type="button" onClick={() => retry().catch((error: Error) => onToast(error.message))}>Retry {stats.errors} failed</button> : null}
              </div>
              <Report report={data.report} done={stats.done} onWrite={() => writeReport().catch((error: Error) => onToast(error.message))} />
              <div className="lp-stats">
                <div className="card stat"><div className="k">Pages analyzed</div><div className="v">{stats.done}</div><div className="s">{stats.total} found from ads</div></div>
                <div className="card stat"><div className="k">Avg. conversion score</div><div className="v">{stats.avgScore ?? "–"}</div><div className="s">0-100, Gemini&apos;s read</div></div>
                <div className="card stat"><div className="k">Avg. ad → page match</div><div className="v">{stats.avgMatch ?? "–"}</div><div className="s">does the page keep the ad&apos;s promise</div></div>
                <div className="card stat"><div className="k">With a form · with an offer</div><div className="v">{stats.withForm} · {stats.withOffer}</div><div className="s">of {stats.done} pages</div></div>
              </div>
              <div className="panels">
                <div className="card panel"><h3>Page types</h3><div className="rows">{bars(stats.types)}</div></div>
                <div className="card panel"><h3>What the main button asks for</h3><div className="rows">{bars(stats.goals)}</div></div>
                <div className="card panel"><h3>Most used CTA text</h3><div className="rows">{bars(stats.ctas)}</div></div>
              </div>
              {data.pages.length ? (
                <div className="lp-grid">{data.pages.map((page) => <PageCard key={page.id} page={page} onOpen={onOpen} />)}</div>
              ) : (
                <div className="empty">
                  <StarIcon />
                  <h3>No landing pages yet</h3>
                  <div>Pages show up here as soon as tracked ads with links are pulled.</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

const PAGE_TABS = [
  ["analysis", "Analysis"],
  ["sections", "Sections"],
  ["ads", "Ads"],
  ["text", "Page text"],
] as const;

function List({ title, items }: { title: string; items?: string[] }) {
  if (!items?.length) return null;
  return <div className="sec"><h4>{title}</h4><ul className="lp-list">{items.map((item) => <li key={item}>{item}</li>)}</ul></div>;
}

export function PageDrawer({
  id,
  onClose,
  onOpenAd,
  onToast,
}: {
  id: number;
  onClose: () => void;
  onOpenAd: (id: number) => void;
  onToast: (message: string) => void;
}) {
  const [page, setPage] = useState<LandingDetail | null>(null);
  const [tab, setTab] = useState<(typeof PAGE_TABS)[number][0]>("analysis");
  const [ads, setAds] = useState<AdCard[] | null>(null);
  const [more, setMore] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setPage(null);
    setAds(null);
  }, [id]);

  // Load the page, and again every 6 s while it is queued or being read.
  useEffect(() => {
    let live = true;
    api<LandingDetail>(`/api/pages/${id}`).then((next) => { if (live) setPage(next); }).catch((error: Error) => onToast(error.message));
    return () => { live = false; };
  }, [id, version, onToast]);
  const pending = page?.status === "queued" || page?.status === "running";
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setVersion((n) => n + 1), 6000);
    return () => clearTimeout(timer);
  }, [pending, page]);

  // Linked ads, 60 at a time.
  const loadAds = useCallback(async (offset: number) => {
    const result = await api<{ ads: AdCard[] }>(`/api/ads?landing=${id}&sort=longest&limit=60&offset=${offset}`);
    setAds((list) => (offset ? [...(list || []), ...result.ads] : result.ads));
  }, [id]);
  useEffect(() => {
    if (tab !== "ads" || !page || ads) return;
    loadAds(0).catch((error: Error) => onToast(error.message));
  }, [tab, page, ads, loadAds, onToast]);

  async function reanalyze() {
    if (!page) return;
    const result = await api<{ queued: boolean }>(`/api/pages/${page.id}/reanalyze`, { method: "POST" });
    onToast(result.queued ? "Queued. Takes a few minutes." : "This page is being read now.");
    setVersion((n) => n + 1);
  }

  async function moreAds() {
    setMore(true);
    try { await loadAds(ads?.length || 0); } finally { setMore(false); }
  }

  const a = page?.analysis || {};
  const proof = a.social_proof || {};
  return (
    <>
      <div className="ov show" onClick={onClose} />
      <div className="drawer show">
        {!page ? <div className="dr-head"><span className="spin" /></div> : (
          <>
            <div className="dr-head">
              <Avatar logo={page.logo} name={page.brand} size="md" />
              <b className="dr-name">{page.brand}</b>
              <span className="muted dr-meta dr-url">{page.url.replace(/^https:\/\//, "")}</span>
              <div className="grow" />
              <a className="btn btn-outline btn-sm" target="_blank" rel="noreferrer" href={page.finalUrl || page.url}>Open page <ExternalIcon /></a>
              <button className="btn btn-ghost btn-icon btn-sm" type="button" onClick={onClose}><CloseIcon /></button>
            </div>
            <div className="dr-body">
              <div className="dr-media page">
                {page.shot ? <img src={page.shot} alt="Full-page screenshot" /> : (
                  <div className="muted lp-noshot">{page.status === "done" ? "No screenshot for this page." : page.status === "error" ? page.error : "Taking the screenshot…"}</div>
                )}
              </div>
              <div className="dr-side">
                <div className="tabs">
                  {PAGE_TABS.map(([key, label]) => (
                    <button key={key} type="button" className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
                      {key === "ads" ? `${label} (${page.adCount})` : label}
                    </button>
                  ))}
                </div>
                <div className="tabpane">
                  {tab === "analysis" ? (page.status !== "done" ? (
                    <>
                      <div className="muted">{page.status === "error" ? `Analysis failed: ${page.error || ""}` : "Gemini is reading this page…"}</div>
                      <div className="mt12"><button className="btn btn-outline btn-sm" type="button" onClick={() => reanalyze().catch((error: Error) => onToast(error.message))}>Analyze again</button></div>
                    </>
                  ) : (
                    <>
                      {a.summary ? <p className="summary">{a.summary}</p> : null}
                      <div className="lp-scoreline">
                        {a.page_type ? <span className="badge badge-secondary cap">{a.page_type}</span> : null}
                        <span className="muted">Score</span><Score value={a.score} />
                        <span className="muted">Ad match</span><Score value={a.message_match?.score} />
                      </div>
                      {a.scores ? (
                        <div className="sub-scores">
                          {["clarity", "offer", "proof", "cta", "friction"].map((key) => (
                            <div key={key}><b>{a.scores?.[key] ?? "–"}</b>{key === "friction" ? "low friction" : key}</div>
                          ))}
                        </div>
                      ) : null}
                      {a.headline ? (
                        <div className="sec"><h4>Hero</h4><div className="quote"><b>{a.headline}</b>{a.subheadline ? <div className="lp-sub">{a.subheadline}</div> : null}</div></div>
                      ) : null}
                      <div className="sec"><div className="kv">
                        {a.value_prop ? <><div className="k">Promise</div><div>{a.value_prop}</div></> : null}
                        {a.target_audience ? <><div className="k">For</div><div>{a.target_audience}</div></> : null}
                        {a.primary_cta ? (
                          <>
                            <div className="k">Main CTA</div>
                            <div>
                              <b>{a.primary_cta}</b>{a.primary_cta_goal ? <span className="muted"> · {a.primary_cta_goal}</span> : null}
                              {a.secondary_cta ? <><br /><span className="muted">2nd: {a.secondary_cta}</span></> : null}
                              {a.cta_count ? <><br /><span className="muted">{a.cta_count} buttons on the page</span></> : null}
                            </div>
                          </>
                        ) : null}
                        <div className="k">Offer</div><div>{a.offer || "None"}{a.pricing_shown ? <span className="muted"> · pricing shown</span> : null}</div>
                        <div className="k">Form</div>
                        <div>{a.form?.present ? <>{(a.form.fields || []).join(", ") || "yes"} <span className="muted">· {a.form.where || ""}</span></> : "No form"}</div>
                        {a.above_the_fold ? <><div className="k">Above the fold</div><div>{a.above_the_fold}</div></> : null}
                        {a.visual_style ? <><div className="k">Look</div><div>{a.visual_style}</div></> : null}
                        {a.length ? <><div className="k">Length</div><div className="cap">{a.length}{page.shotHeight ? <span className="muted"> · {Math.round(page.shotHeight / 800)} screens</span> : null}</div></> : null}
                        {a.tone ? <><div className="k">Tone</div><div>{a.tone}</div></> : null}
                      </div></div>
                      {a.message_match?.notes ? <div className="sec"><h4>Ad → page match</h4><div className="lp-notes">{a.message_match.notes}</div></div> : null}
                      {proof.logos?.length || proof.stats?.length || proof.testimonials || proof.ratings ? (
                        <div className="sec">
                          <h4>Social proof</h4>
                          <div className="muted lp-notes">
                            {[proof.testimonials ? `${proof.testimonials} testimonials` : "", proof.case_studies ? `${proof.case_studies} case studies` : "", proof.ratings || ""].filter(Boolean).join(" · ")}
                          </div>
                          {proof.stats?.length ? <div className="chips mt6">{proof.stats.map((item) => <span className="badge badge-brand" key={item}>{item}</span>)}</div> : null}
                          {proof.logos?.length ? <div className="chips mt6">{proof.logos.map((item) => <span className="badge" key={item}>{item}</span>)}</div> : null}
                        </div>
                      ) : null}
                      <List title="What works" items={a.strengths} />
                      <List title="What hurts conversion" items={a.weaknesses} />
                      <List title="Ideas to steal or beat" items={a.steal} />
                      <Chips title="Claims" items={a.key_claims} />
                      <Chips title="Objections handled" items={a.objections_handled} />
                      <div className="desc mt16">
                        Analyzed {dateLabel(page.analyzedAt)} · {Number(page.credits).toFixed(2)} credits ·{" "}
                        <button className="linkish" type="button" onClick={() => reanalyze().catch((error: Error) => onToast(error.message))}>analyze again</button>
                      </div>
                    </>
                  )) : null}
                  {tab === "sections" ? (a.sections?.length ? a.sections.map((section, index) => (
                    <div className="sect" key={`${section.type}-${index}`}>
                      <span className="n">{index + 1}</span>
                      <div><b>{section.type}</b>{section.title ? ` · ${section.title}` : ""}<div className="muted">{section.summary || ""}</div></div>
                    </div>
                  )) : <div className="muted">No sections read yet.</div>) : null}
                  {tab === "ads" ? (!ads ? <span className="spin" /> : ads.length ? (
                    <>
                      <div className="minis">
                        {ads.map((ad) => (
                          <div className="mini" key={ad.id} onClick={() => onOpenAd(ad.id)}>
                            <MiniMedia ad={ad} />
                            <div className="tx"><Platform id={ad.platform} /> {ad.active ? "Active" : "Inactive"}{ad.days ? ` · ${ad.days}d` : ""}<br />{ad.hook || ad.headline || ""}</div>
                          </div>
                        ))}
                      </div>
                      {ads.length < page.adCount ? (
                        <div className="mt12">
                          <button className="btn btn-outline btn-sm" type="button" disabled={more} onClick={() => moreAds().catch((error: Error) => onToast(error.message))}>
                            {more ? "Loading…" : `Show more (${page.adCount - ads.length} left)`}
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : <div className="muted">No ads.</div>) : null}
                  {tab === "text" ? (page.markdown ? <div className="pre lp-text">{page.markdown}</div> : <div className="muted">No page text.</div>) : null}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
