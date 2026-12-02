/* Evolve Console: complete live telemetry and local save analytics. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  let currentSave = null;
  let liveConnected = false;
  let allDataRows = [];
  const GAME_ORIGIN = window.location.hostname === "agent-red-surplus.github.io" ? "https://agent-red-surplus.github.io" : "https://evolve-modded-d6d9e.web.app";
  const isObj = (v) => v !== null && typeof v === "object";
  const isRecord = (v) => isObj(v) && !Array.isArray(v);
  const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  // Group thousands, suppress unnecessary decimals, and avoid noisy long fractions.
  const fmt = (v) => {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return "—";
    const n = Number(v), a = Math.abs(n);
    if (a >= 1e9) return new Intl.NumberFormat(undefined, { notation:"compact", compactDisplay:"short", maximumFractionDigits:2 }).format(n);
    if (a > 0 && a < 1e-7) return n.toExponential(2);
    return new Intl.NumberFormat(undefined, { maximumFractionDigits:a < 1 ? 6 : 2, minimumFractionDigits:0 }).format(n);
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const entries = (o) => isRecord(o) ? Object.entries(o) : [];
  const displayValue = (v) => {
    if (v === null) return "null";
    if (typeof v === "object") {
      try { return JSON.stringify(v); } catch { return "[object]"; }
    }
    return String(v);
  };

  function decode(raw) {
    const text = raw.trim().replace(/^["']|["']$/g, "");
    if (!text) throw new Error("The file is empty.");
    try {
      const parsed = JSON.parse(text);
      if (isRecord(parsed)) return parsed;
      if (typeof parsed === "string") return decode(parsed);
      throw new Error("JSON must contain an Evolve save object.");
    } catch (jsonError) {
      if (jsonError.message.includes("Evolve save object")) throw jsonError;
    }
    if (!window.LZString) throw new Error("The compression decoder did not load.");
    const unpacked = LZString.decompressFromBase64(text);
    if (!unpacked) throw new Error("This does not look like a valid Evolve Base64 export.");
    const parsed = JSON.parse(unpacked);
    if (!isRecord(parsed)) throw new Error("The decoded save is not an Evolve game-state object.");
    return parsed;
  }

  // Evolve stores resources in global.resource. Keep the game's separate
  // diff/delta/rate fields separate instead of guessing which one is "rate".
  function analyzeResources(g) {
    return entries(g.resource).map(([name,r]) => ({
      key:name, name:r.name || name, current:num(r.amount), min:num(r.min), max:num(r.max),
      diff:num(r.diff), display:r.display, raw:r
    }));
  }

  function prestigeName(key) {
    const names = {
      plasmid:"Plasmids", anti:"Anti-Plasmids", antiplasmid:"Anti-Plasmids",
      phage:"Phage", dark:"Dark Energy", harmony:"Harmony Crystals",
      blood:"Blood Stones", artifact:"Artifacts", supercoiled:"Supercoiled Plasmids",
      cores:"AI Cores", ai_core:"AI Cores", soul_gem:"Soul Gems",
      servant:"Servants", pillar:"Pillars", elysium:"Elysium"
    };
    return names[String(key).toLowerCase()] || String(key).replace(/[_-]+/g," ").replace(/\b\w/g,m=>m.toUpperCase());
  }

  // Prestige currencies are stored separately from ordinary resources.
  // Evolve's current prestige balance is global.prestige[name].count.
  function analyzePrestige(g) {
    return entries(g.prestige).map(([name,p]) => ({
      key:name, name:(p && (p.name || p.label)) || prestigeName(name), count:num(p && p.count), raw:p
    })).filter(p => p.count !== null || isRecord(p.raw));
  }

  // Hell observations are saved in global.portal.observe.stats. Evolve uses
  // five seconds per game day; the gem rate below is an observed average, not
  // a deterministic drop rate.
  function analyzeHell(g) {
    const portal = isRecord(g.portal) ? g.portal : {};
    const observe = isRecord(portal.observe) && isRecord(portal.observe.stats) ? portal.observe.stats : {};
    const total = isRecord(observe.total) ? observe.total : {};
    const period = isRecord(observe.period) ? observe.period : {};
    const sumGroup = (group) => entries(group).reduce((sum,[,value]) => sum + (num(value) || 0),0);
    const gemCount = (stats) => sumGroup(stats.gems);
    const killCount = (stats) => sumGroup(stats.kills);
    const periodDays = num(period.days) || 0;
    const totalDays = num(total.days) || 0;
    const sample = periodDays > 0 ? period : total;
    const sampleDays = periodDays > 0 ? periodDays : totalDays;
    const sampleGems = gemCount(sample);
    const gemRate = sampleDays > 0 ? sampleGems / (sampleDays * 5) : null;
    const threat = num(portal.fortress && portal.fortress.threat);
    let threatLevel = null;
    if (threat !== null) threatLevel = threat < 1000 ? 1 : threat < 1500 ? 2 : threat < 2000 ? 3 : threat < 3000 ? 4 : threat < 5000 ? 5 : 6;
    const minions = isRecord(portal.minions) ? portal.minions : {};
    const hellTech = entries(g.tech).filter(([key]) => String(key).toLowerCase().startsWith("hell"));
    const hellStructures = entries(portal).filter(([key,value]) =>
      !["observe","minions","fortress","throne"].includes(key) &&
      isRecord(value) && (num(value.count) !== null || num(value.on) !== null || num(value.rank) !== null)
    );
    return {
      unlocked: hellTech.length > 0 || isRecord(portal.fortress) || isRecord(portal.observe),
      threat, threatLevel, walls:num(portal.fortress && portal.fortress.walls), garrison:num(portal.fortress && portal.fortress.garrison), patrols:num(portal.fortress && portal.fortress.patrols), patrolSize:num(portal.fortress && portal.fortress.patrol_size), biome:(g.city && g.city.biome) || null, minionsCount:num(minions.count), demonSpawns:num(minions.spawns),
      periodDays, totalDays, periodKills:killCount(period), totalKills:killCount(total),
      periodGems:gemCount(period), totalGems:gemCount(total), sampleDays, sampleGems,
      gemRate, sampleName:periodDays > 0 ? "Observation period" : "Total observation history",
      hellTech, hellStructures
    };
  }

  // Evolve building state is initialized by initStruct() from struct().d and
  // saved under global[sector][building], with count inside the d object.
  // Detect that real schema across all game sectors, including nested additions.
  // Evolve stores actual structure records directly under each sector, usually
  // as { count, on, ... }; some older/imported records may wrap that in .d.
  // Only inspect sector-level records: nested counters (ranks, missions, etc.)
  // are not separate buildings and must not inflate the total.
  function analyzeBuildings(g) {
    const sectorNames = ["city","space","interstellar","galaxy","portal","eden","tauceti","civic"];
    const found = [];
    for (const sector of sectorNames) {
      for (const [name,value] of entries(g[sector])) {
        if (!isRecord(value)) continue;
        const data = isRecord(value.d) ? value.d : value;
        if (!Object.prototype.hasOwnProperty.call(data,"count")) continue;
        const count = num(data.count);
        if (count === null) continue;
        found.push({
          sector, name, count, on:num(data.on),
          details:Object.fromEntries(Object.entries(data).filter(([k])=>!["count","on"].includes(k)))
        });
      }
    }
    return found;
  }

  // Exhaustive scalar/object-leaf index of the received game state.
  // No arbitrary depth, item-count, or section exclusions: every saved field
  // can be found here, including settings, history and nested systems.
  function flattenAll(root) {
    const rows = [];
    const seen = new WeakSet();
    function walk(value,path) {
      if (value !== null && typeof value === "object") {
        if (seen.has(value)) { rows.push([path,"[Repeated reference]"]); return; }
        seen.add(value);
        const keys = Array.isArray(value) ? value.map((_,i)=>String(i)) : Object.keys(value);
        if (!keys.length) rows.push([path || "(root)",Array.isArray(value) ? "[]" : "{}"]);
        for (const key of keys) walk(value[key],Array.isArray(value) ? path+"["+key+"]" : (path ? path+"."+key : key));
      } else {
        rows.push([path || "(root)",displayValue(value)]);
      }
    }
    walk(root,"");
    return rows;
  }

  function setLiveStatus(connected, sentAt) {
    liveConnected = connected;
    $("mode").textContent = connected ? "LIVE CONNECTED" : "WAITING FOR GAME";
    $("mode").style.borderColor = connected ? "#315e50" : "#705c32";
    $("mode").style.color = connected ? "var(--accent)" : "var(--warn)";
    $("connection-heading").textContent = connected ? "Live connection active." : "Waiting for Evolve…";
    $("demo-banner").hidden = connected;
    $("save-status").textContent = connected
      ? "Live game state · Updated " + new Date(sentAt || Date.now()).toLocaleTimeString() + " · Game cloud sync runs separately"
      : "No live game connection.";
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== GAME_ORIGIN || (window.opener && event.source !== window.opener) || !event.data || event.data.type !== "EVOLVE_LIVE_STATE") return;
    if (!event.data.state || typeof event.data.state !== "object") return;
    setLiveStatus(true,event.data.sentAt);
    render(event.data.state,"Live Evolve game");
    $("mode").textContent = "LIVE CONNECTED";
    $("save-title").textContent = "Live game state";
    $("import-status").textContent = "Receiving live stats directly from Evolve.";
  });
  window.addEventListener("message", event => {
    if (event.origin !== GAME_ORIGIN || (window.opener && event.source !== window.opener) || !event.data || event.data.type !== "EVOLVE_CLOUD_STATUS") return;
    const message = String(event.data.message || "Game cloud sync status received.");
    $("save-status").textContent = "Game cloud sync: " + message;
    const gameStatus = $("game-settings-status");
    if (gameStatus) gameStatus.textContent = message;
  });
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage({type:"EVOLVE_CONSOLE_READY"},GAME_ORIGIN);
  }

  window.importCloudSnapshot = function(state,savedAt,gameId) {
    if(liveConnected || !state || typeof state!=="object") return false;
    render(state,"Cloud snapshot · account linked game");
    $("mode").textContent="CLOUD SNAPSHOT";
    $("mode").style.borderColor="#315e50";
    $("mode").style.color="var(--accent)";
    $("connection-heading").textContent="Cloud snapshot imported.";
    $("demo-banner").hidden=false;
    $("save-status").textContent="Cloud save · Last updated "+(savedAt instanceof Date?savedAt.toLocaleString():new Date(savedAt || Date.now()).toLocaleString())+" · Account cloud save";
    return true;
  };

  function metric(label,value,sub="") {
    return '<article class="metric-card"><div class="muted">'+esc(label)+'</div><div class="metric-value">'+esc(value)+'</div><div class="muted metric-sub">'+esc(sub)+'</div></article>';
  }
  function renderTable(headers,rows,empty) {
    if (!rows.length) return '<p class="muted">'+esc(empty)+'</p>';
    return '<div class="table-scroll"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(row=>'<tr>'+row.map(cell=>'<td>'+esc(cell == null ? "—" : cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  }
  function drawAllData(filter="") {
    const q=filter.trim().toLowerCase();
    const rows=q ? allDataRows.filter(([p,v])=>p.toLowerCase().includes(q)||v.toLowerCase().includes(q)) : allDataRows;
    $("all-data-summary").innerHTML = renderTable(["Full game-state path","Value"],rows,"No fields were found in the received game state.");
    $("all-data-count").textContent = rows.length.toLocaleString()+" / "+allDataRows.length.toLocaleString()+" fields";
  }

  function render(g,filename) {
    currentSave=g;
    const resources=analyzeResources(g);
    const prestige=analyzePrestige(g);
    const hell=analyzeHell(g);
    const buildings=analyzeBuildings(g);
    const technologies=entries(g.tech).map(([name,level])=>({name,level:num(level),raw:level}));
    const stats=flattenAll(g.stats || {}).map(([path,value])=>["global.stats."+path,value]);
    const allFields=flattenAll(g);
    allDataRows=allFields;
    const species=g.race && (g.race.species || g.race.name) || "Unknown";
    const built=buildings.reduce((sum,b)=>sum+Math.max(0,b.count),0);
    const meta=[
      metric("Game version",g.version ?? "Not present","Version stored in game state"),
      metric("Species",species,"Current race"),
      metric("Resource types",fmt(resources.length),"Every entry in global.resource"),
      metric("Structure types",fmt(buildings.length),"Initialized sector-level structure records"),
      metric("Total buildings / structures",fmt(built),"Sum of owned structure counts across all sectors"),
      metric("Technologies",fmt(technologies.length),"Every entry in global.tech"),
      metric("Indexed fields",fmt(allFields.length),"Complete recursive game-state index"),
      metric("Game days",fmt(num(g.stats?.days) ?? 0),"Recorded in game statistics")
    ];
    $("save-meta").innerHTML=meta.join("");

    const resourceRows = resources.sort((a,b)=>(b.current??0)-(a.current??0)).map(r=>{
      const isSoulGem = /soul[_ -]?gem/i.test(r.key) || /soul[_ -]?gem/i.test(r.name);
      const rate = isSoulGem ? hell.gemRate : r.diff;
      const rateText = isSoulGem
        ? (hell.gemRate === null ? "No Hell observation sample" : fmt(hell.gemRate)+" /s (observed estimate)")
        : (rate === null ? "Unavailable" : (rate > 0 ? "+" : "")+fmt(rate)+" /s");
      const rateSource = isSoulGem ? (hell.gemRate === null ? "Waiting for Hell observation days" : hell.sampleName+" · stochastic average") : "Evolve net change (production − consumption)";
      return [
        r.name,
        r.current===null?"Unavailable":fmt(r.current),
        r.min===null?"0 (game floor)":fmt(r.min),
        r.max===null?"Unknown":r.max<0?"No storage cap":fmt(r.max),
        rateText,
        rateSource
      ];
    });
    $("resource-summary").innerHTML=renderTable(
      ["Resource name (Evolve)","Current amount owned","Minimum amount","Maximum storage","Net change per second","Rate source"],
      resourceRows,
      "No resources found in global.resource."
    );

    $("hell-summary").innerHTML=renderTable(
      ["Hell condition / exact game statistic","Current value"],
      [
        ["Hell state",hell.unlocked?"Hell data unlocked / present":"Hell data not present in this save"],
        ["Current biome (global.city.biome)",hell.biome===null?"Not recorded":hell.biome],
        ["Hellscape biome active",hell.biome==="hellscape"?"Yes":"No"],
        ["Fortress threat (global.portal.fortress.threat)",hell.threat===null?"Not recorded":fmt(hell.threat)],
        ["Fortress wall integrity (global.portal.fortress.walls)",hell.walls===null?"Not recorded":fmt(hell.walls)+"%"],
        ["Fortress garrison size (global.portal.fortress.garrison)",hell.garrison===null?"Not recorded":fmt(hell.garrison)],
        ["Hell patrol count (global.portal.fortress.patrols)",hell.patrols===null?"Not recorded":fmt(hell.patrols)],
        ["Soldiers per Hell patrol (global.portal.fortress.patrol_size)",hell.patrolSize===null?"Not recorded":fmt(hell.patrolSize)],
        ["Fortress threat tier (Evolve threshold)",hell.threatLevel===null?"Not recorded":"Tier "+hell.threatLevel],
        ["Minions system count (global.portal.minions.count)",hell.minionsCount===null?"Not recorded":fmt(hell.minionsCount)],
        ["Demon spawns recorded (global.portal.minions.spawns)",hell.demonSpawns===null?"Not recorded":fmt(hell.demonSpawns)],
        ["Hell observation days — period",fmt(hell.periodDays)],
        ["Hell observation days — total",fmt(hell.totalDays)],
        ["Hell kills — observation period",fmt(hell.periodKills)],
        ["Hell kills — total observations",fmt(hell.totalKills)],
        ["Soul Gems found — observation period",fmt(hell.periodGems)],
        ["Soul Gems found — total observations",fmt(hell.totalGems)],
        ["Estimated Soul Gems per second ("+hell.sampleName+")",hell.gemRate===null?"Not enough observation time":fmt(hell.gemRate)+" /s"],
        ["Estimated Soul Gems per hour ("+hell.sampleName+")",hell.gemRate===null?"Not enough observation time":fmt(hell.gemRate*3600)+" /hour"],
        ["Estimate sample length",hell.sampleDays>0?fmt(hell.sampleDays)+" game days":"0 game days · estimate unavailable"]
      ],
      "Hell condition data is not present in the received game state."
    );

    $("hell-tech-summary").innerHTML=renderTable(
      ["Hell technology / condition name","Research level / saved value"],
      hell.hellTech.map(([key,value])=>[key.replace(/[_-]+/g," ").replace(/\b\w/g,m=>m.toUpperCase()),num(value)===null?displayValue(value):fmt(value)]),
      "No Hell-prefixed technologies are recorded."
    );

    $("hell-structures-summary").innerHTML=renderTable(
      ["Hell / Portal structure name","Built count","Active count","Rank"],
      hell.hellStructures.map(([key,value])=>[key.replace(/[_-]+/g," ").replace(/\b\w/g,m=>m.toUpperCase()),num(value.count)===null?"—":fmt(value.count),num(value.on)===null?"—":fmt(value.on),num(value.rank)===null?"—":fmt(value.rank)]),
      "No Hell / Portal structure counts are recorded."
    );

    $("prestige-summary").innerHTML=renderTable(
      ["Prestige currency (specific name)","Amount owned","Other saved fields"],
      prestige.sort((a,b)=>a.name.localeCompare(b.name)).map(p=>[
        p.name,p.count===null?"Unavailable":fmt(p.count),
        displayValue(Object.fromEntries(entries(p.raw).filter(([k])=>k!=="count")))
      ]),
      "No prestige currencies found in global.prestige.");

    $("building-summary").innerHTML=renderTable(
      ["Sector","Building path","Count","Active / on","Other saved fields"],
      buildings.sort((a,b)=>a.sector.localeCompare(b.sector)||a.name.localeCompare(b.name)).map(b=>[
        b.sector,b.name,b.count,b.on===null?"—":fmt(b.on),displayValue(b.details)
      ]),"No initialized building structures were detected. The full data explorer below still lists every sector field.");

    $("tech-summary").innerHTML=renderTable(
      ["Technology","Level / saved value"],
      technologies.map(t=>[t.name,t.level===null?displayValue(t.raw):fmt(t.level)]),
      "No technology entries found in global.tech.");

    $("stats-summary").innerHTML=renderTable(["Exact global.stats path","Recorded value"],stats,
      "No statistics found in global.stats.");

    $("all-data-count").textContent=allFields.length.toLocaleString()+" fields";
    drawAllData($("data-filter").value);
    $("save-title").textContent=filename || "Evolve game state";
    if(!liveConnected) $("save-status").textContent="Decoded locally. Nothing has been uploaded.";
    $("save-results").hidden=false;
    $("demo-banner").hidden=true;
    $("import-status").textContent="Successfully decoded an Evolve save.";
  }

  function activateAnalyticsTab(name) {
    const buttons = Array.from(document.querySelectorAll("[data-analytics-tab]"));
    const panes = Array.from(document.querySelectorAll("[data-analytics-pane]"));
    if (!buttons.some(button => button.dataset.analyticsTab === name)) return;
    buttons.forEach(button => {
      const selected = button.dataset.analyticsTab === name;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.tabIndex = selected ? 0 : -1;
    });
    panes.forEach(pane => {
      const selected = pane.dataset.analyticsPane === name;
      pane.hidden = !selected;
      pane.setAttribute("aria-hidden", selected ? "false" : "true");
      pane.classList.toggle("active", selected);
      pane.style.setProperty("display", selected ? "block" : "none", "important");
      pane.style.setProperty("visibility", selected ? "visible" : "hidden", "important");
    });
    const selectedPane = document.querySelector('[data-analytics-pane="' + name + '"]');
    if (selectedPane) selectedPane.scrollIntoView({ block: "nearest", behavior: "auto" });
  }
  // Public bridge used by the HTML buttons; reliable on touch browsers too.
  window.switchAnalyticsTab = activateAnalyticsTab;
  // Use delegated capture-phase handling so tab clicks still work if the
  // live renderer refreshes content or individual controls are re-created.
  document.addEventListener("click",event=>{
    const button=event.target && event.target.closest ? event.target.closest("[data-analytics-tab]") : null;
    if(!button) return;
    event.preventDefault();
    activateAnalyticsTab(button.dataset.analyticsTab);
  },true);
  document.addEventListener("keydown",event=>{
    const button=event.target && event.target.closest ? event.target.closest("[data-analytics-tab]") : null;
    if(!button) return;
    const tabs=[...document.querySelectorAll("[data-analytics-tab]")];
    const index=tabs.indexOf(button);
    let next=index;
    if(event.key==="ArrowRight") next=(index+1)%tabs.length;
    else if(event.key==="ArrowLeft") next=(index-1+tabs.length)%tabs.length;
    else if(event.key==="Home") next=0;
    else if(event.key==="End") next=tabs.length-1;
    else return;
    event.preventDefault();
    activateAnalyticsTab(tabs[next].dataset.analyticsTab);
    tabs[next].focus();
  });
  activateAnalyticsTab("overview");

  $("data-filter").addEventListener("input",()=>drawAllData($("data-filter").value));
  $("save-file").addEventListener("change",async(event)=>{
    const file=event.target.files && event.target.files[0];
    if(file) importText(await file.text(),file.name);
  });
  function importText(text,name) {
    try { render(decode(text),name); }
    catch(e) { $("import-status").textContent=e.message || "Could not decode this save."; }
  }
  $("decode-button").addEventListener("click",()=>importText($("save-text").value,"Pasted Evolve export"));
  $("reset-button").addEventListener("click",()=>{
    if(liveConnected) return;
    currentSave=null; allDataRows=[];
    $("save-results").hidden=true; $("demo-banner").hidden=false;
    $("import-status").textContent="No save imported.";
    $("save-file").value=""; $("save-text").value="";
  });
  $("download-json").addEventListener("click",()=>{
    if(!currentSave) return;
    const blob=new Blob([JSON.stringify(currentSave,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const link=document.createElement("a"); link.href=url; link.download="evolve-complete-state.json"; link.click();
    URL.revokeObjectURL(url);
  });
})();