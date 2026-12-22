# Radar public job index

This project builds compact change files for job readers. Each successful build publishes a versioned GitHub release. A daily scheduled build uses standard Linux runners in this public repository. No personal accounts, resumes, preferences or application history are inputs.

## Files

- manifest.json identifies the build, previous tag, snapshot dates and provider revisions. Each source advances independently.
- When the reader has the matching from revision, a provider's .jsonl.gz file carries changed records and closed URL identifiers. Verify its byte length and SHA-256 digest before committing any changes. Missing, held, failed or incomplete sources are never closure events.
- A SuccessFactors patch can include a deadlineShift object. For this source only, move all stored dates equal to its from timestamp to its to timestamp before applying individual upserts and closures, all in the same transaction. Fixed dates are reasserted as upserts. Clients without this feature should use a complete source snapshot when this field is present.
- A first primary build establishes the baseline. Bootstrap a primary provider from its matching original snapshot. Sources with an extra_ prefix also publish a .full.jsonl.gz snapshot for initial sync. Open-Apply feeds use ATS tenant labels, which may differ from employer names. Identical canonical posting URLs are excluded against their primary platform.
- A manual build with the baseline option publishes ordered .base.jsonl.gz streams. Each record starts with its 32-character identity, a space and a JSON object. These allow readers to reconcile missing and closed URLs when their prior revision has aged out. Normal scheduled releases only carry primary changes.
- state.tar contains the builder's binary URL identifiers, record fingerprints and normalized public employer names for overlap checks. Job readers do not need it. The five latest releases are retained.
- Run npm ci and npm test with Node 24. Use SAMPLE=apple,google node build.mjs in an empty working directory with the project files to sample two providers locally. The published workflow rejects sample builds.

Data availability depends on provider schedules and successful publication. An open record is not a guarantee that the job is still available. Check the original link. No descriptions are distributed.

## Sources and attribution

- [Stapply public snapshots](https://github.com/kalil0321/ats-scrapers) under [CC0](https://creativecommons.org/publicdomain/zero/1.0/) for dataset rights held by the provider.
- [Open Job Data by ScholarWeave](https://huggingface.co/datasets/scholarweave/Jobs-Dataset-v2) under the [Apache 2.0 license](https://github.com/adityashaw970/radar-job-index/blob/main/OPENJOBS-LICENSE.txt). The modified extra_openjobs feed selects public metadata with matching platform, tenant and company ID, last seen in the preceding 14 days. It omits primary employer names and previously indexed URLs. Listings can leave this supplement when another provider covers the employer.
- [Open-Apply](https://huggingface.co/datasets/edwarddgao/open-apply-jobs) for supplementary ATS metadata. The original job text belongs to the employers.
- taiwanjobs includes [Taiwan Workforce Development Agency, Ministry of Labor job listings](https://data.gov.tw/dataset/44062), 2026, [Open Government Data License 1.0](https://data.gov.tw/license).
- teaching_vacancies includes [Department for Education, England](https://teaching-vacancies.service.gov.uk) public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).