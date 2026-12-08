// Types of the extension SDK that Copilot provides to extensions at run time (it is never installed).
// Only what this extension uses is declared.
declare module "@github/copilot-sdk/extension" {
    export class CanvasError extends Error {
        constructor(code: string, message: string);
        code: string;
    }

    export interface CanvasContext {
        instanceId: string;
        input?: unknown;
        session?: { workingDirectory?: string };
    }

    export interface CanvasAction {
        name: string;
        description: string;
        inputSchema?: object;
        handler: (ctx: any) => Promise<unknown>;
    }

    export interface CanvasDefinition {
        id: string;
        displayName: string;
        description: string;
        inputSchema?: object;
        actions: CanvasAction[];
        open: (ctx: any) => Promise<{ url: string; title?: string }>;
        onClose?: (ctx: any) => void;
    }

    export interface Canvas {}

    export interface Session {
        log?: (message: string, options?: { level?: string; ephemeral?: boolean }) => Promise<void> | void;
    }

    export function createCanvas(definition: CanvasDefinition): Canvas;
    export function joinSession(options: { canvases?: Canvas[] }): Promise<Session>;
}
