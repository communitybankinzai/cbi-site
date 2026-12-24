"""携帯会社の通信障害が「発生中」なら、CiDAO の受け口を呼ぶ（その会社を選んだ会員にだけプッシュが届く）。

発生中の間は毎回呼ぶ。同じ eventId を二重に送らないのは CiDAO 側（送った記録）なので、
呼び出しに失敗しても次の回にもう一度試せる。
環境変数 CARRIER_ALERT_KEY（GitHub の secret）が無ければ何もしない。
使い方: python pipeline/notify_carrier_alert.py [--check]
  --check は合言葉が通るかの確認だけ（送らない・記録しない・人数はログに出さない）。
"""
import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

URL = "https://cidao.vercel.app/api/disaster/carrier-alert"
STATUS = Path(__file__).resolve().parent.parent / "cyber-status.json"


def post(key, body):
    req = urllib.request.Request(URL, data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json", "x-carrier-alert-key": key})
    with urllib.request.urlopen(req, timeout=40) as res:
        return json.loads(res.read())


def active_events(data):
    items = ((data or {}).get("carriers") or {}).get("items", [])
    return [{"carrier": x["key"], "eventId": x["eventId"], "basis": x["basis"], "firstSeenAt": x["firstSeenAt"]}
            for x in items if x.get("state") == "発生中" and x.get("eventId")]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    key = os.environ.get("CARRIER_ALERT_KEY", "")
    if not key:
        print("CARRIER_ALERT_KEY が無いので、通知の呼び出しは飛ばします")
        return 0
    if args.check:
        events = [{"carrier": "docomo", "eventId": "docomo-000000000000", "dryRun": True}]
    else:
        events = active_events(json.loads(STATUS.read_text(encoding="utf-8")))
    failed = 0
    for event in events:
        try:
            result = post(key, event)
            # このリポジトリの実行ログは公開なので、人数は出さない
            print(event["carrier"], event["eventId"], "確認ok" if result.get("dryRun") else result.get("skipped") or "送信した")
        except Exception as exc:
            failed += 1
            print(event["carrier"], event["eventId"], "失敗:", f"{type(exc).__name__}: {exc}"[:200])
    if not events:
        print("発生中の通信障害はありません")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
