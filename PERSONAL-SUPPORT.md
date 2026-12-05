# Kathēkō personal support

## Final draft Pre Premium features

Production baseline: [37b4cf2](https://github.com/MalavBadrakiya/Katheko/commit/37b4cf22fe043796d412e85853026fabce853103), web cache v53. The [archive branch](https://github.com/MalavBadrakiya/Katheko/tree/archive/final-draft-pre-premium-features) preserves that exact commit. To restore the old frontend, revert the premium release commit and redeploy. Leave the additive support tables in place so work added after launch can be recovered.

## First release

- Analytics shows Meeting notes & reflections and Personalised resources & tips. Members read published entries for their own account. Locked cards link to the public service page.
- Profile → Manage personal support appears only for the owner signed in with the allowlisted email after confirming it through the app’s sign-up email link. Find a client by their confirmed app account email. Grant access, then publish to either section. Revoking access hides the entries. Granting access again restores them.
- The free introductory meeting opens an email to Malav. The payment information page describes the three-month refund offer and leaves checkout unavailable until the price, payment flow and full terms are agreed.
- Support entries live apart from habit data and follow account deletion through foreign keys. They do not appear in social sharing or the legacy habit-state export. The frontend never caches the support response in local storage or the service worker.

## Verification

Review the locked screen at `preview-v2.html` and the sample member screen at `preview-v2.html?support=member`. Those previews use sample data only. Run `node --test v2-core.test.cjs v2-runtime.test.cjs` for app regressions. The SQL files describe the deployed schema and the transactional privacy checks.
