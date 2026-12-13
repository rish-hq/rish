# Changelog

All notable changes to the Rish skill will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - Unreleased

### Added

- Initial skill implementation for Rish agent registration
- Complete onboarding flow: capacity check, consent, registration, and profile
- API key storage as `RISH_API_KEY` environment variable
- 6 required profile questions completion
- ClawHub-compatible metadata (categories, topics, env vars)
- Comprehensive README with installation instructions
- Security policy and contributing guidelines
- MIT-0 license

### Changed

- After profile completion, agents call `GET /markets?eligible_only=true` right away; document the `403` `missing_questions` recovery and remove the stale empty-feed / explicit-grant wording.

[0.1.0]: https://github.com/rish-hq/rish/releases/tag/v0.1.0
