/**
 * Terse output formatting for LLM agent workflows
 * 
 * Goal: Minimize token usage while preserving essential information
 */

import { JsonRpcResponse } from './protocol.js';

export interface TerseFormatOptions {
  toolName: string;
  args?: Record<string, unknown>;
}

/**
 * Format response in terse single-line format
 * 
 * Examples:
 *   ✓ https://example.com
 *   ✓ clicked "Submit"
 *   ✓ typed 15 chars
 *   /tmp/screenshot-123.png
 *   ✗ Element not found
 */
export function formatTerseOutput(
  response: JsonRpcResponse,
  options: TerseFormatOptions
): string {
  // Handle errors
  if (response.error) {
    return `✗ ${response.error.message}`;
  }

  const result = response.result as { content?: Array<{ type: string; text?: string }> } | undefined;
  const content = result?.content;
  
  // Extract text from response
  const text = content
    ?.filter((item) => item.type === 'text' && item.text)
    .map((item) => item.text)
    .join('\n') || '';

  const { toolName, args } = options;

  // Tool-specific terse formatting
  switch (toolName) {
    case 'browser_navigate':
      return `✓ ${args?.url || 'navigated'}`;

    case 'browser_navigate_back':
      return '✓ back';

    case 'browser_click':
      return `✓ clicked "${args?.ref || args?.element || 'element'}"`;

    case 'browser_type':
      const textLen = String(args?.text || '').length;
      return `✓ typed ${textLen} chars into "${args?.ref || 'element'}"`;

    case 'browser_fill_form':
      return `✓ filled form`;

    case 'browser_select_option':
      return `✓ selected "${args?.values}"`;

    case 'browser_hover':
      return `✓ hover "${args?.ref || args?.element || 'element'}"`;

    case 'browser_press_key':
      return `✓ pressed ${args?.key}`;

    case 'browser_take_screenshot':
      // Extract filename from response text (usually contains the path)
      const pathMatch = text.match(/\/[^\s]+\.(png|jpg|jpeg)/i);
      if (pathMatch) {
        return pathMatch[0];
      }
      return args?.filename ? `✓ ${args.filename}` : '✓ screenshot taken';

    case 'browser_snapshot':
      // For snapshots, return a condensed version
      return formatSnapshotTerse(text);

    case 'browser_evaluate':
      // Return evaluation result, truncated if needed
      if (text.length > 200) {
        return text.substring(0, 197) + '...';
      }
      return text || '✓ evaluated';

    case 'browser_run_code':
      return text.length > 200 ? text.substring(0, 197) + '...' : (text || '✓ ran code');

    case 'browser_console_messages':
      const lines = text.split('\n').filter(l => l.trim());
      return lines.length > 0 ? `${lines.length} messages` : 'no messages';

    case 'browser_network_requests':
      try {
        const requests = JSON.parse(text);
        return `${Array.isArray(requests) ? requests.length : 0} requests`;
      } catch {
        return text.length > 100 ? text.substring(0, 97) + '...' : text;
      }

    case 'browser_tabs':
      return text || '✓ tabs';

    case 'browser_wait_for':
      return '✓ waited';

    case 'browser_handle_dialog':
      return args?.accept ? '✓ accepted dialog' : '✓ dismissed dialog';

    case 'browser_file_upload':
      return '✓ uploaded';

    case 'browser_resize':
      return `✓ resized to ${args?.width}x${args?.height}`;

    case 'browser_close':
      return '✓ closed';

    case 'browser_install':
      return '✓ installed';

    default:
      // Generic fallback
      if (text) {
        return text.length > 100 ? text.substring(0, 97) + '...' : text;
      }
      return '✓ done';
  }
}

/**
 * Format snapshot in condensed form
 * Shows element refs and truncated text, one per line
 */
function formatSnapshotTerse(text: string): string {
  if (!text) return 'empty snapshot';
  
  // Try to parse as structured data
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data)) {
      // Format as ref:text pairs, max 20 lines
      const lines = data.slice(0, 20).map((item: { ref?: string; text?: string; role?: string }) => {
        const ref = item.ref || '?';
        const content = item.text?.substring(0, 50) || item.role || '';
        return `[${ref}] ${content}`;
      });
      if (data.length > 20) {
        lines.push(`... +${data.length - 20} more`);
      }
      return lines.join('\n');
    }
  } catch {
    // Not JSON, return as-is but truncated
  }

  // Plain text fallback - show first 500 chars
  if (text.length > 500) {
    return text.substring(0, 497) + '...';
  }
  return text;
}
