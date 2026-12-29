import { NextResponse } from 'next/server'
import { githubCallStats } from '@/lib/modules/code-review/github'
import { gitlabCallStats } from '@/lib/modules/forge/gitlab'

/** GitHub (and GitLab) API calls made by this app in the last hour, by kind — to find what spends the quota. */
export async function GET() {
  return NextResponse.json({ ...githubCallStats(), gitlab: gitlabCallStats() })
}
