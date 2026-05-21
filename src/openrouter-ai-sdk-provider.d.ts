declare module '@openrouter/ai-sdk-provider' {
  export function createOpenRouter(options: {
    apiKey: string;
  }): (model: string) => unknown;
}
