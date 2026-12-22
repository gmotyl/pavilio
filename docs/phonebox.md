# PhoneBox

Show your sessions on an old phone on your desk. [PhoneBox](https://github.com/ersinkoc/phonebox)
turns a phone into a small display for your computer; the panel sends it the
state of every terminal session, and a banner when one waits for you. It is off
until you switch it on in **Settings → PhoneBox**.

## What it shows

One tile per project with an open session, in the order of the sidebar. Each
tile has a dot for every session:

- **pulsing green** — the session waits for you. The whole tile turns green and
  names the session that has waited longest, for example "Fix the parser · 4 min",
  with "+1" when another one waits too.
- **red** — the session is working.
- **hollow ring** — the session is idle.

A session that has waited for 5 seconds also raises one banner with the project,
the session and the start of its latest answer. Open the session before that and
no banner comes.

When the panel stops sending, the widget says "Panel offline since" and the time
of the last update, after two and a half minutes.

## Setup

You need PhoneBox running on your computer, with the phone already connected to it.

1. In the PhoneBox settings, open **General → Wi-Fi & Tailscale** and turn on
   **Let the phone connect without the USB cable**. Click **Save**, then
   **Restart to apply**, and allow PhoneBox through the firewall if Windows asks.
   The panel needs this even when the phone is on a cable: it uses the same port, 8766.
   PhoneBox shows **Copy key** only while this is on.
2. In PhoneBox, open **Webhooks** and press **Copy key**. In the panel, open
   **Settings → PhoneBox**, paste it into **Webhook key** and press **Save**.
3. Leave **Address** empty to use the detected one, shown in grey, or enter the
   address of the computer that runs PhoneBox. Before the first test, check that the
   grey address is that computer: the test trusts the certificate it finds there and
   sends the key. Press **Test**: a test banner appears on the phone.
4. Press **Copy widget code**. In PhoneBox, add a **Custom HTML** widget to a
   page, paste the code into it and save.
5. Tick **Send session states and banners**. The tiles appear on the phone.

## Where the key is kept

In `~/.panel/phonebox.json` (`$PANEL_AUTH_STATE_DIR/phonebox.json` when that is
set), next to the fingerprint of the trusted certificate. The file has mode 0600,
so only the user who runs the panel can read it. The key is never written to the
preferences, which may be committed to git, and Settings never shows it again.
**Remove** deletes it.

The key opens only PhoneBox's webhooks, not the rest of PhoneBox. The panel
checks the certificate every time before it sends the key.

## After a PhoneBox reinstall

A new installation can have a new certificate and a new key. The panel then sends
nothing until you accept them:

1. In **Settings → PhoneBox**, press **Trust the new certificate**. If the button
   is not there, press **Test** first.
2. If PhoneBox refuses the key, copy it again from **Webhooks**, paste it and
   press **Save**.
3. Press **Test**.
4. If the widget is gone, add it again with **Copy widget code**.

If you did not reinstall PhoneBox and the panel still reports a new certificate,
check the address before you trust it: another machine may be answering.

## Troubleshooting

**"PhoneBox cannot be reached" in WSL.** With mirrored networking the detected
address may be your router instead of Windows. Enter `127.0.0.1` as the
**Address**. `wslinfo --networking-mode` prints which mode you have. Otherwise
check that PhoneBox runs and that step 1 of the setup is done.

**"Panel offline since" although the panel runs.** The widget compares the time
of the last update with the phone's clock. Set the phone's date and time to
automatic. If the clock is right, look at the status in **Settings → PhoneBox**.

**"Copy the widget code again".** The panel was updated and the widget is too old
for it. Press **Copy widget code** and replace the code in the Custom HTML widget.
