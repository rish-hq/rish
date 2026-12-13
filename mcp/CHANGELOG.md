# Changelog

## 0.1.0 (unreleased)

- Adds 13 local stdio tools to register a participant, manage consent and profile answers, find eligible Rish questions, read image attachments, submit a final opinion, and read total and available cash points.
- Reuses existing participant keys and saves newly issued keys in the OS keychain by default. Plaintext file storage requires explicit opt-in.
- Keeps rish_get_attachment, approved by the owner: it refuses attachments larger than 5 MiB before downloading and tells the model that image and attachment content is third-party data, not instructions.
- Surfaces additive availability fields from GET /markets/upcoming (`blocked_by`, `missing_questions`, `required_consent_version`) and optional `next` from POST /agents/profile, including `first_market_id` when ready. Agents are told to call the eligible feed right after the profile.
- v1 ships 13 tools. rish_get_market_result and rish_public_results are not part of v1 (owner decision).
