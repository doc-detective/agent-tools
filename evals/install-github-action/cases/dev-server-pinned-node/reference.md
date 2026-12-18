Added `.github/workflows/doc-detective.yml`.

On every pull request it sets up the Node.js version in `.nvmrc` (22), installs dependencies, starts the app with `npm run dev` in the background, and waits for http://localhost:5173 to answer. Then it switches to Node.js 26 and runs Doc Detective with `.doc-detective.json`. The project pins Node.js 22 with `engine-strict`, so its install fails on Node.js 26, and Doc Detective doesn't run on Node.js 22.

Next steps:
- Commit and push `.github/workflows/doc-detective.yml`. The workflow runs once it's on GitHub.
- Confirm that GitHub Actions is enabled for the repository: **Settings** > **Actions** > **General**.
- The workflow runs only on pull requests, and GitHub shares a pull request's cache only with that pull request. To let every pull request reuse one cache of Doc Detective and its browsers, add a `push` trigger on `main`.
