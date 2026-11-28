# Visual2Code

Backend setup, Redis/BullMQ operation, job API usage, and test instructions are
documented in [Backend/README.md](./Backend/README.md).

## Sign-in

Authentication uses [Clerk](https://clerk.com): Google, Microsoft, GitHub,
GitLab and email + password, plus teams (Clerk Organizations) with invites
and admin/member roles. Before the app will run, create a Clerk application
and add its keys to `Backend/.env` and `Frontend/visual2code/.env.local`;
the steps are in [Backend/README.md](./Backend/README.md#authentication-clerk).
