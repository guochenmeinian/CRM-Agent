"""Browser regression for a running chat. Only the stream and its records are simulated."""
import json
import os
from playwright.sync_api import sync_playwright, expect


def test_chat():
    base = os.getenv("CRM_WEB_URL", "http://localhost:3000")
    started, replayed, finished, errors = [], [], {}, []

    def intercept(route):
        req = route.request
        path = req.url.split("/api/v1/")[-1].split("?")[0]
        if path == "runs/stream":
            query = req.post_data_json["instruction"]
            started.append(query)
            entries = [
                dict(type="status", stage="ready", run_id=query, ms=0),
                dict(type="step_start", step=1),
                dict(type="text", step=1, delta="Working on " + query),
            ]
            data = "".join("data: " + json.dumps(dict(ev, stream=query, cursor=str(i)+"-0"))+"\n\n"
                           for i, ev in enumerate(entries, 1))
            # Drop the stream before [DONE] to exercise recovery without a second POST.
            return route.fulfill(content_type="text/event-stream", body=data)
        if path == "runs/replay":
            body = req.post_data_json
            stream, cursor = body["stream"], body["cursor"]
            replayed.append((stream,cursor))
            events = []
            if cursor == "3-0":
                events.append(dict(type="text",stream=stream,cursor="4-0",step=1,delta=" resumed"))
            elif stream in finished:
                events.append(dict(type="result",stream=stream,cursor="5-0",record=finished[stream]))
            return route.fulfill(json={"data":events})
        if path.startswith("threads/"):
            key = path.split("/")[-1]
            if key not in finished:
                return route.fulfill(status=404,json={"detail":"Thread not saved yet"})
            return route.fulfill(json={"data":[finished[key]]})
        if path == "runs":
            return route.fulfill(json={"data":list(finished.values())})
        if req.method == "POST":
            return route.abort()
        return route.continue_()

    def complete(name):
        finished[name] = dict(run_id=name, thread=name, free=True, query=name,
                              harness="crm-pi", org_type="b2b", completed=True, answer="Done "+name,
                              calls=[], steps=1, ms=3000, traj=[], error="")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width":1400,"height":880}, reduced_motion="reduce")
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/api/v1/**",intercept)
        page.set_default_timeout(8000)
        page.goto(base)
        def send(name):
            page.get_by_label("Message",exact=True).fill(name)
            page.get_by_role("button",name="Send",exact=True).click()
            expect(page.get_by_text("Working on "+name+" resumed",exact=True)).to_be_visible()
        try:
            send("alpha")
            page.get_by_role("link",name="Evaluation",exact=True).click()
            page.wait_for_url("**/eval")
            page.get_by_role("link",name="Chat",exact=True).click()
            expect(page.get_by_text("Working on alpha resumed",exact=True)).to_be_visible()
            page.get_by_role("button",name="New chat",exact=True).click()
            send("bravo")
            page.get_by_role("button",name="alpha",exact=True).click()
            expect(page.get_by_text("Working on alpha resumed",exact=True)).to_be_visible()
            page.reload()
            expect(page.get_by_text("Working on alpha resumed",exact=True)).to_be_visible()
            complete("bravo")
            expect(page.get_by_text("In progress · 1",exact=True)).to_be_visible()
            expect(page.get_by_text("Working on alpha resumed",exact=True)).to_be_visible()
            complete("alpha")
            expect(page.get_by_text("Done alpha",exact=True)).to_be_visible()
            page.get_by_role("button",name="bravo",exact=True).click()
            expect(page.get_by_text("Done bravo",exact=True)).to_be_visible()
            assert started == ["alpha","bravo"], started
            assert replayed.count(("alpha","3-0")) == 1, replayed
            assert not errors, errors
            print("PASS: navigation, two concurrent chats, dropped stream, refresh, background completion, exactly two starts")
        except Exception:
            print("Starts", started, "replay", replayed[-6:], "errors",errors[:2])
            print(page.url, page.locator("body").inner_text()[:480])
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    test_chat()
