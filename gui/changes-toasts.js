/** @typedef {import("./changes-embed").Binding} Binding */

/** Shows the page's toasts natively. Their buttons run back in the page, but one that uses a drafted message has to work
 * once that page is gone.
 * @param {WindowContext} ctx
 * @param {{failed:(directory:string,spec:ToastSpec)=>void,send:(binding:Binding,message:object)=>boolean,useDraft:(directory:string,message:string)=>void}} host */
function pageToasts(ctx, { failed, send, useDraft }) {
  const { Toast } = ctx.services
  /** @param {Binding} binding @param {object} message */
  return (binding, message) => {
    const title = "title" in message && typeof message.title === "string" ? message.title : ""
    const id = "id" in message && typeof message.id === "string" ? message.id : ""
    if (!title || !id) return
    const error = "error" in message && message.error === true
    const description =
      "description" in message && typeof message.description === "string" ? message.description : undefined
    const labels =
      "actions" in message && Array.isArray(message.actions)
        ? message.actions
            .flatMap((/** @type {unknown} */ label) => (typeof label === "string" ? [label] : []))
            .slice(0, 3)
        : []
    const draft = "draft" in message && typeof message.draft === "string" ? message.draft : ""
    /** @type {ToastSpec} */
    const spec = {
      title,
      description,
      actions: labels.map((label, index) => ({
        label,
        variant: index ? "secondary" : undefined,
        run: () => {
          if (draft) return useDraft(binding.directory, draft)
          if (!send(binding, { kind: "toastAction", id, index }))
            Toast.Error(`Could not run ${label}. Its Git changes tab was closed or reloaded.`)
        },
      })),
    }
    if (error) failed(binding.directory, spec)
    else Toast.Show(spec)
  }
}
module.exports = { pageToasts }
