import type { NextConfig } from 'next'

const config: NextConfig = {
  // Load the demo with Node instead of bundling it: it reads the review page from the repository.
  serverExternalPackages: ['hitl-reference-demo'],
}

export default config
