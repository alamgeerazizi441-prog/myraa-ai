/**
 * Types and interfaces for the Myraa AI Assistant.
 */

export type AssistantState = 'disconnected' | 'connecting' | 'connected' | 'listening' | 'speaking' | 'error';

export interface ToolCallPayload {
  id: string;
  name: string;
  args: any;
}

export interface ActiveTool {
  id: string;
  name: string;
  args: any;
  status: 'pending' | 'success' | 'error';
  resultMessage?: string;
}
