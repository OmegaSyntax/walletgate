# Releasing

Pushing a version tag such as `v0.2.0` publishes everything:

| Where | What | How |
|---|---|---|
| PyPI | `walletgate`, `walletgate-tools` | `release.yml`, trusted publishing (no token) |
| npm | `walletgate` | `release.yml`, trusted publishing from the second version on |
| Packagist | `walletgate/walletgate` | Packagist reads the new tag from GitHub by itself |
| GitHub release | `walletgate-php.zip`, `walletgate-woocommerce.zip`, `walletgate-widget.js` | `release.yml` |

## One-time setup

1. **Make the repository public.** Packagist only reads public repositories, npm only adds provenance for public
   ones, and publishing a package makes the code public anyway.

   ```
   gh repo edit OmegaSyntax/walletgate --visibility public --accept-visibility-change-consequences
   ```

2. **PyPI.** Create an account on [pypi.org](https://pypi.org) and turn on two-factor login. Open
   [Publishing](https://pypi.org/manage/account/publishing/) and add two pending publishers on the GitHub tab:

   | PyPI project name | Owner | Repository name | Workflow name | Environment name |
   |---|---|---|---|---|
   | `walletgate` | `OmegaSyntax` | `walletgate` | `release.yml` | `pypi` |
   | `walletgate-tools` | `OmegaSyntax` | `walletgate` | `release.yml` | `pypi-tools` |

   A pending publisher does not reserve the name. The first upload does.

3. **npm.** Create an account on [npmjs.com](https://www.npmjs.com) and turn on two-factor login. npm can only trust
   a workflow for a package that already exists, so publish the first version from your own computer:

   ```
   cd node
   npm login
   npm ci
   npm publish --access public
   ```

   Then, **on the day you push the next tag**, open npmjs.com → `walletgate` → Settings → Trusted publisher →
   GitHub Actions and enter: user `OmegaSyntax`, repository `walletgate`, workflow filename `release.yml`,
   environment `npm`, and allow `npm publish`. npm drops a trusted publisher that is not used within 2 days, which
   is why it waits for a release day. Once a release has gone through, set Publishing access to "Require
   two-factor authentication and disallow tokens".

4. **Packagist.** Sign in at [packagist.org](https://packagist.org) with GitHub as OmegaSyntax, click Submit and
   paste `https://github.com/OmegaSyntax/walletgate`. Packagist then picks up every new tag by itself.

For the first release, do steps 1 to 4 and then push the tag `v0.1.0` as below. The npm job sees that 0.1.0 is
already on npm and skips it.

## Each release

1. Put the new version in every one of these. `python spec/check_version.py` names any that disagree, and CI runs
   it on every push.
   - `python/pyproject.toml` and `python/walletgate/__init__.py`
   - `tools/pyproject.toml` (raise its `walletgate>=` too when the tool needs the new library)
   - `node/package.json` and `node/package-lock.json`: `npm version 0.2.0 --no-git-tag-version` in `node/` does both
   - `php/src/Gateway.php` (`VERSION`)
   - `examples/php/wordpress/walletgate-woocommerce/walletgate-woocommerce.php` (`Version:`)
2. Commit, push and wait for CI to pass.
3. Tag and push the tag:

   ```
   git tag v0.2.0
   git push origin v0.2.0
   ```

The Release workflow then stops if the tag and the versions disagree, publishes `walletgate` and then
`walletgate-tools` to PyPI, tests and publishes the npm package, and creates the GitHub release with the zips.

Re-running a failed release is safe: a version that is already on PyPI or npm is skipped. A version number can
never be used twice on PyPI or npm, even after deleting it, so a broken release is fixed with a new version.

GitHub creates the environments `pypi`, `pypi-tools` and `npm` on the first run. Under Settings → Environments you
can add yourself as a required reviewer, so nothing is published until you approve it.
