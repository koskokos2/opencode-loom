const START = "GitHub didn't confirm"

/** What a write answers when GitHub may have accepted it although no reply arrived. */
export const UNCONFIRMED = `${START} the change. It may have gone through, so check the pull request before trying again.`
export const UNCONFIRMED_POST = `${START} the comment. It may have been posted, so check the pull request before sending it again.`

/** Whether a write's outcome is unknown rather than failed. */
export const unconfirmed = (output: string) => output.startsWith(START)
