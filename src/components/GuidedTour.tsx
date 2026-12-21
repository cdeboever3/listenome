import { useRef, useState } from 'react'

type Step = { title: string; text: string }
type Preference = 'completed' | 'dismissed'
const preferenceKey = (id: string) => 'listenome.tour.' + id

function preference(id: string): Preference | null {
  try {
    const value = localStorage.getItem(preferenceKey(id))
    return value === 'completed' || value === 'dismissed' ? value : null
  } catch {
    return null
  }
}

export function GuidedTour({ id, title, steps }: { id: string; title: string; steps: readonly [Step, ...Step[]] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [saved, setSaved] = useState(() => preference(id))
  const [step, setStep] = useState(0)
  function restart() {
    try { localStorage.removeItem(preferenceKey(id)) } catch { /* Storage can be disabled. */ }
    setSaved(null)
    setStep(0)
    dialog.current?.showModal()
  }
  function finish(status: Preference) {
    try { localStorage.setItem(preferenceKey(id), status) } catch { /* The tour can still be used. */ }
    setSaved(status)
    dialog.current?.close()
  }
  return (
    <>
      <button ref={trigger} className="plain tour-trigger" onClick={restart}>{saved ? 'Restart tour' : title}</button>
      <dialog ref={dialog} aria-label={title} className="dates guided-tour"
        onCancel={(event) => { event.preventDefault(); finish('dismissed') }}
        onClose={() => trigger.current?.focus()}>
        <div aria-live="polite">
          <p className="caption">Step {step + 1} of {steps.length}</p>
          <h2>{steps[step].title}</h2>
          <p>{steps[step].text}</p>
        </div>
        <div className="tour-actions">
          <button className="plain" onClick={() => finish('dismissed')}>Dismiss tour</button>
          {step > 0 && <button className="choice" onClick={() => setStep(step - 1)}>Previous</button>}
          <button className="choice" onClick={() => {
            if (step === steps.length - 1) finish('completed')
            else setStep(step + 1)
          }}>{step === steps.length - 1 ? 'Finish tour' : 'Next'}</button>
        </div>
      </dialog>
    </>
  )
}
