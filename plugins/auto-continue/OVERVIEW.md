# Auto-Continue on Limit

Automatically resumes an agent conversation after a provider rate or usage limit resets, repeating until the task completes.

## How it works

1. When an agent turn fails due to a provider usage, rate, or quota limit, the plugin adds an **Автопродолжить** button in the chat composer bar and inside the limit error card.
2. Pressing the button arms auto-continue for that agent and extracts the reset time from the error message or Paseo's provider usage data.
3. Once the reset time passes (plus a configurable buffer), the plugin verifies that the agent has not already completed or been closed, then sends the continuation prompt.
4. If the agent hits another limit before finishing, the plugin waits for the next reset and continues again until the agent completes, is canceled, or reaches the configured maximum attempt count.

## Settings

- **Continue prompt**: message sent automatically when resuming.
- **Buffer after reset**: extra delay after the reported reset timestamp.
- **Maximum attempts**: safety limit for consecutive automatic retries.
- **Fallback retry delay**: base wait interval when a provider does not report a reset time.
