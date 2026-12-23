/** What the server adds to the output when a checkout worked but its hook failed. */
export const hookWarning = (output: string) => /^warning: (Switched to .+ hook failed\.)$/m.exec(output)?.[1]
