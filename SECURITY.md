# Security

Sende can control a phone, so weaknesses matter. Please don't open a public issue for one. Use **Security › Report a vulnerability** on this repository's GitHub page, and say what you did, what happened and which version you used.

We fix the newest version only.

Worth knowing before you report:

- Sharing with a browser uses http inside the local network, protected by a PIN with a limited number of tries. This is a known limit: phones don't trust a certificate for a local address.
- Android's wireless debugging has its own rules and prompts. Sende opens the port only for setting up, and doesn't use it for data.
