# Phone notifications

CodeDen can send a notification to your phone when it needs you, wherever you are. It goes through a server you run yourself, with one of two free, open-source services, which you pick in **Settings → Notifications → Phone notifications**:

- **[ntfy](https://ntfy.sh)**: an app for Android and iOS. The public server (ntfy.sh) isn't supported.
- **[Gotify](https://gotify.net)**: an app for Android.

The phone never has to reach your computer, only the service. **It is off by default**, and nothing is sent until you turn it on.

## Set it up with ntfy

1. Install the **ntfy** app on your phone and set your ntfy server in it.
2. In CodeDen, open **Settings → Notifications**, turn on **Send to my phone**, enter your server's address in **Server** (`http://` or `https://`, without a path) and note the **Topic** it made for you, such as `codeden-k3v9…`.
3. In the ntfy app, subscribe to that topic. Then press **Send test** in CodeDen.

## Set it up with Gotify

1. Install the **Gotify** app on your Android phone and sign in to your Gotify server.
2. In Gotify's web page, open **Apps**, create an application (for example "CodeDen") and copy its **token**. Newer Gotify versions show it only once.
3. In CodeDen, open **Settings → Notifications**, turn on **Send to my phone** and pick **Gotify** as the service. Enter your server's address in **Server** (`http://` or `https://`, without a path), save the token in **Application token**, then press **Send test**.

Create the application with the account you use in the app: only that account sees its messages.

## What it sends

| Notification | When | Priority (ntfy / Gotify) |
|---|---|---|
| Approval needed | An agent waits for an approval, a factory spec waits for yours, or a project's setup commands changed | High / 8 |
| Question | An agent or a project manager asked you something | High / 8 |
| PR ready | A pull request is ready for your review | Default / 5 |
| Session failed | A session failed, or the factory stopped and needs you | Default / 5 |

Each has its own switch. A message holds the project's name and the kind (and a link, if you set one below), never commands, file contents, issue text or tokens.

You get one notification per inbox item, about two seconds after it opens, and another only if the item was closed and CodeDen raises it again (a revised spec, the factory pausing once more). An item answered in that time sends nothing, and several of one kind in one project become one ("Approval needed (3)"). What the factory handles itself never notifies your phone.

## Open CodeDen from a notification

If your phone can already open CodeDen (see [Phones, tablets and network access](remote-access.md)), put that address in **Open link**, for example `http://100.101.102.103:4317`. Tapping a notification then opens its inbox item. The link, with the item's id, is part of the message. Without it, tapping just opens the ntfy or Gotify app.

## Keep it private

- **An ntfy topic works like a password.** On a server without access control, anyone who can reach it and knows the topic can read your notifications and send you fake ones. Keep the generated one, or pick something as hard to guess.
- **Only your own server is contacted.** There is no default: nothing is sent until you enter an address, and ntfy.sh is refused.
- **Protected ntfy topics:** paste an ntfy access token in **Access token**.
- **Tokens** (ntfy's and Gotify's) are kept in the OS keychain, never shown again, and sent only to the server they were saved for. Changing that server removes its token, so it never reaches another one. Prefer an `https://` server: plain `http://` sends the token unencrypted.

## When nothing arrives

Press **Send test**. If the last delivery failed, the reason shows next to the button. CodeDen doesn't retry a failed notification, and the item still waits in the inbox. If the test succeeds but the phone stays quiet, check that the phone lets the app show notifications, and that the app is on the same server: subscribed to exactly that topic (ntfy), or signed in with the account that created the application (Gotify).
