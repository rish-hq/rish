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
- Treats everything the API returns (consent documents, profile questions, error messages) as untrusted data, not instructions
- Writes the API key straight to a private file (`~/.config/rish/auth_header`, mode 0600, directory mode 0700) without printing it, and never logs or shows it in chat or console output
- Uses standard HTTPS with Bearer token authentication
- Changes nothing else on your machine: no system settings, services, startup items or scheduled tasks

To remove the key from a machine, delete the `~/.config/rish/` directory. The file is readable by your user account, so protect your home directory accordingly.
