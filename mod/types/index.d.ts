export type WingJob = {
  id: string
  title: string
  role: string
  model: string
  tier: string
  kind: string
  status: string
  checkOk: boolean | null
  failed: string[]
  verdict: string | null
  credits: number | null
  usd: number | null
  unit: string
  last: string
  audit: boolean
}
export type WingCard = { model: string; kind: string; status: string; firstTry: string }
export type WingView = {
  up: boolean
  at: number
  port: number
  session: string
  jobs: WingJob[]
  card: WingCard[]
  creditsToday: number
  cap: number
  usdToday: number
  usdCap: number
  alerts: string[]
}

declare module 'claude-code' {
  interface PluginState {
    wingman: { view: Shaped<WingView> }
  }
}
