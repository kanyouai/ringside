# Skills and MCP

Use an administrator account. On a phone, open **More** to find **Voice agent**, **Skills** and **MCP connections**.

## Write a skill

![Skill library and starter examples](screenshots/skills.png)

1. Open **Skills → New skill** or choose a starter example.
2. Name it and write short, specific instructions. Use **Import Markdown** to load a single `.md`, `SKILL.md` or text file. The importer reads a simple `name` field from front matter or uses the first heading or filename.
3. Review the text before enabling it. Imported skills start disabled. Click **Save skill**.
4. Click **Preview instructions** to see the combined prompt. The same skills apply in both guided and custom mode. To test model behaviour, make a live test call to your own number after configuring providers.

Example file for a follow-up conversation

```markdown
---
name: Confirm a callback
---
If someone asks for a callback, ask which day and time would suit them.
Confirm the time zone. Repeat the time and wait for their agreement before
using book_callback. If the tool fails, say the team needs to confirm.
```

A skill is text sent to the model. Scripts, dependencies and external files never run. Keep credentials and private data out of skills. The library holds 40 skills of up to 3,000 characters each, with six active at once. A new call takes a snapshot. Deleting a skill leaves earlier snapshots intact.

## Give the voice agent an external lookup

![MCP configuration in demo mode](screenshots/mcp.png)

1. In the full app, open **MCP connections → Add server**. Enter a name, a trusted public HTTPS Streamable HTTP endpoint and an optional read-only bearer token. Enter the token alone. Keep secrets out of the URL.
2. Choose **Discover tools**. Review each tool's description and input fields. Select only the tools the agent should use, then **Save tools**. Newly discovered tools start off.
3. Describe when to use the lookup in a skill. For example, “If asked about opening hours, look up the requested weekday. Do not send the caller's details. If the lookup fails, offer to take a message.”
4. Test with your own number and check **Settings → Audit log** for lookup attempts. Turn off a tool and save, or disconnect the server, to block further requests. To change credentials or refresh a catalog, disconnect and add the server again.

The app accepts tools that declare `readOnlyHint: true`, do not declare destructive behaviour and use simple string, number, integer or boolean inputs. It checks up to five pages and saves up to 40 compatible tools per server. Up to eight servers and 12 enabled tools are supported. The agent can request six lookups per active AI call. Each lookup has a 5.5 second timeout and returns up to 3,000 characters of text or serialized structured data. No external tool calls run during scripted demos.

A read-only annotation is a claim by the provider. Verify the provider and limit its credentials independently. The model chooses arguments, which may include personal information. The external server receives those arguments. Its output goes to the language model and may be spoken during the call. Audit events contain identifiers and success status, without arguments or results. Do not grant access to private information that a caller should never hear.

### Local servers

The dialer blocks private network destinations by default. For a trusted local service, set the exact server URL in the dialer's `.env` and restart. Multiple URLs can be separated by commas.

```dotenv
MCP_PRIVATE_URLS=http://127.0.0.1:8081/mcp
```

Inside Docker, use the server's service name on a shared network. Loopback inside the app container points to the app itself. Use HTTPS for traffic across networks. Redirects, URL credentials, query strings, stdio, legacy SSE endpoints and interactive OAuth flows are unsupported.

## Read dialer reports from a client

1. Under **MCP connections → Read the dialer from an MCP client**, choose **Create access token**.
2. Copy the token immediately into your client's secret store. Only its digest is kept. There is one active token per workspace.
3. Configure the client for Streamable HTTP and copy the server URL from the page. Add an `Authorization` header with the value `Bearer YOUR_TOKEN`. Use HTTPS for remote access. Browser origins other than the configured app origin are rejected.
4. Ask for this week's connection count or the latest campaign statuses. **Replace token** and **Revoke access** invalidate the previous credential for all clients.

Example for clients that accept a JSON server list and custom headers. Replace both placeholders using the client's secure configuration.

```json
{
  "mcpServers": {
    "ringside": {
      "url": "https://dialer.example.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

| Tool | Inputs | Result |
|---|---|---|
| `call_statistics` | Optional `period` of `day`, `week` or `month` | Totals since the start of the period in the configured time zone, excluding test and prepared calls |
| `campaign_status` | None | Latest 50 campaign IDs, names, creation dates and statuses |

Keep private information out of campaign names. This endpoint offers no contact or recording access and no actions to place calls, send texts or edit data. In the temporary demo the token expires when the app stops.
