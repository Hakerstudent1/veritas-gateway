#!/usr/bin/env python3
"""
Heal pre-fix probe rows: recompute impossible tok/s (buffered-relay flush
artifacts, live-caught 28,000-35,000 tok/s on zai lanes) into honest
WALL-CLOCK tok/s from the stored durationMs + char counts, and stamp
detailJson with speedBasis='wall-clock' so consumers know the basis.

Idempotent: rows already carrying speedBasis in detailJson are skipped.
"""
import json
import sqlite3

DB = "/home/z/my-project/db/custom.db"
PHYSICAL_MAX = 1000  # tok/s above this is a measurement artifact, not decode speed

con = sqlite3.connect(DB)
cur = con.cursor()

cur.execute("SELECT COUNT(*) FROM ProbeResult")
total = cur.fetchone()[0]
print(f"ProbeResult rows: {total}")

# candidate artifact rows: ok speed probes with impossible tok/s and no basis marker
cur.execute(
    """
    SELECT id, visibleTokPerSec, allInTokPerSec, visibleChars, reasoningChars,
           durationMs, detailJson
    FROM ProbeResult
    WHERE ok = 1 AND testKind = 'speed'
      AND (visibleTokPerSec > ? OR allInTokPerSec > ?)
    """,
    (PHYSICAL_MAX, PHYSICAL_MAX),
)
rows = cur.fetchall()
print(f"artifact candidates (> {PHYSICAL_MAX} tok/s): {len(rows)}")

healed = 0
nulls = 0
for rid, vtok, atok, vchars, rchars, dur, detail in rows:
    if detail:
        try:
            if json.loads(detail).get("speedBasis"):
                continue  # already stamped
        except Exception:
            pass
    # recompute over the FULL wall clock (TTFT included): that is the honest
    # number a user of the site experiences on a buffered-relay lane
    if dur and dur > 0 and vchars is not None:
        new_v = round((vchars / 4) / (dur / 1000), 1)
        new_a = round(((vchars + (rchars or 0)) / 4) / (dur / 1000), 1)
        stamp = json.dumps({"speedBasis": "wall-clock", "healed": True, "artifactWas": {"visibleTokPerSec": vtok, "allInTokPerSec": atok}})
        cur.execute(
            "UPDATE ProbeResult SET visibleTokPerSec=?, allInTokPerSec=?, detailJson=? WHERE id=?",
            (new_v, new_a, stamp, rid),
        )
        healed += 1
        print(f"  healed {rid[:12]}: {vtok} -> {new_v} tok/s (wall-clock, {dur} ms, {vchars} chars)")
    else:
        # cannot recompute honestly -> do not leave an impossible number
        cur.execute(
            "UPDATE ProbeResult SET visibleTokPerSec=NULL, allInTokPerSec=NULL, detailJson=? WHERE id=?",
            (json.dumps({"speedBasis": "wall-clock", "healed": True, "unmeasurable": True}), rid),
        )
        nulls += 1
        print(f"  nulled {rid[:12]}: {vtok} tok/s, no stored duration to recompute from")

con.commit()
print(f"done: {healed} healed, {nulls} nulled (no honest basis available)")

# report the current top speeds after healing for sanity
cur.execute(
    "SELECT requestedModel, servedBy, MAX(visibleTokPerSec) FROM ProbeResult "
    "WHERE ok=1 AND testKind='speed' GROUP BY requestedModel ORDER BY 3 DESC LIMIT 8"
)
print("\npost-heal top visible tok/s per model (sanity: all should be < 1000):")
for r in cur.fetchall():
    print(f"  {r[0]:28s} {r[1]:12s} {r[2]}")
con.close()
