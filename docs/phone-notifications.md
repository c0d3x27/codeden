# Phone notifications

CodeDen can send a notification to your phone when it needs you, wherever you are. It uses [ntfy](https://ntfy.sh), a free, open-source notification service: CodeDen posts a short message to a *topic*, and the ntfy app on your phone shows it. The phone doesn't have to reach your computer. **It is off by default**, and nothing is sent until you turn it on.

## Set it up

1. Install the **ntfy** app on your phone (Android or iOS).
2. In CodeDen, open **Settings → Notifications**, turn on **Send to my phone** and note the **Topic** it made for you, such as `codeden-k3v9…`.
3. In the ntfy app, subscribe to that topic. Then press **Send test** in CodeDen.

## What it sends

| Notification | When | Priority |
|---|---|---|
| Approval needed | An agent waits for an approval, a factory spec waits for yours, or a project's setup commands changed | High |
| Question | An agent or a project manager asked you something | High |
| PR ready | A pull request is ready for your review | Default |
| Session failed | A session failed, or the factory stopped and needs you | Default |

Each has its own switch. A message holds the project's name and the kind (and a link, if you set one below), never commands, file contents, issue text or tokens.

You get one notification per inbox item, about two seconds after it opens, and another only if the item was closed and CodeDen raises it again (a revised spec, the factory pausing once more). An item answered in that time sends nothing, and several of one kind in one project become one ("Approval needed (3)"). What the factory handles itself never notifies your phone.

## Open CodeDen from a notification

If your phone can already open CodeDen (see [Phones, tablets and network access](remote-access.md)), put that address in **Open link**, for example `http://100.101.102.103:4317`. Tapping a notification then opens its inbox item. The link, with the item's id, is part of the message. Without it, tapping just opens the ntfy app.

## Keep it private

- **The topic works like a password.** On the public server, anyone who knows it can read your notifications and send you fake ones. Keep the generated one, or pick something as hard to guess.
- **Use your own server** if you prefer: run ntfy yourself and put its address in **Server**, `http://` or `https://`, without a path. Prefer `https://` when you use a token, which plain `http://` sends unencrypted.
- **Protected topics:** paste an ntfy access token in **Access token**. It is kept in the OS keychain, never shown again, and sent only to the server above. Changing the server removes it, so it never reaches another one.

## When nothing arrives

Press **Send test**. If the last delivery failed, the reason shows next to the button. CodeDen doesn't retry a failed notification, and the item still waits in the inbox. If the test succeeds but the phone stays quiet, check that the app is subscribed to exactly that topic on the same server, and that the phone lets ntfy show notifications.
