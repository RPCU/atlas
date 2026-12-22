"""Weekly Discord digest of what jellysweep is going to delete.

Run by the jellysweep-discord CronJob: reads the in-cluster deletions feed
(feed/deletions_feed.py, sidecar of jellysweep) and posts one embed to the
Discord webhook in DISCORD_WEBHOOK_URL (Vault secrets-production/jellysweep/discord).
"""
import json
import os
import sys
import urllib.request

FEED_URL = os.environ.get("FEED_URL", "http://jellysweep.media:8099/deletions")
WEBHOOK = os.environ.get("DISCORD_WEBHOOK_URL", "")
SITE = os.environ.get("JELLYSWEEP_URL", "https://jellysweep.rpcu.io")
LIMIT = 4000  # Discord embed description max is 4096


def main():
    if not WEBHOOK:
        print("DISCORD_WEBHOOK_URL is not set: nothing sent")
        return 0
    with urllib.request.urlopen(FEED_URL, timeout=30) as r:
        items = json.load(r)["items"]

    if items:
        lines = []
        for i in items:
            d = i["days_left"]
            when = "today" if d == 0 else "in 1 day" if d == 1 else f"in {d} days"
            year = f" ({i['year']})" if i.get("year") else ""
            lines.append(f"• **{i['title']}**{year} · {i['library']} — {when} ({i['delete_at']})")
        desc, shown = "", 0
        for line in lines:
            if len(desc) + len(line) + 60 > LIMIT:
                break
            desc += line + "\n"
            shown += 1
        if shown < len(lines):
            desc += f"…and {len(lines) - shown} more\n"
        desc += f"\nWant to keep something? Request it on [Jellysweep]({SITE})."
        title = f"🧹 Leaving Jellyfin soon ({len(items)})"
        color = 0xE74C3C if items[0]["days_left"] <= 7 else 0x2FA3E0
    else:
        title, desc, color = "🧹 Leaving Jellyfin soon", "Nothing is scheduled for deletion.", 0x2ECC71

    payload = {
        "username": "Jellysweep",
        "embeds": [{"title": title, "url": SITE, "description": desc, "color": color}],
    }
    req = urllib.request.Request(
        WEBHOOK,
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "jellysweep-digest"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        print(f"sent {len(items)} items, Discord answered {r.status}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
