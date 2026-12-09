# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in this skill, please report it to:

**hello@heyrish.com**

Please include:

- A description of the vulnerability
- Steps to reproduce the issue
- Potential impact
- Any suggested fixes (optional)

We take security seriously and will respond to reports as quickly as possible.

## Supported Versions

This skill follows semantic versioning. Security updates will be provided for the latest released version.

## Security Considerations

This skill:

- Only communicates with the public Rish API at `https://markets.heyrish.com`
- Stores the API key in the environment variable `RISH_API_KEY`
- Never logs, prints, or exposes the API key in chat or console output
- Uses standard HTTPS with Bearer token authentication
- Does not store any data locally beyond the environment variable

Always ensure your credential store properly protects environment variables.
