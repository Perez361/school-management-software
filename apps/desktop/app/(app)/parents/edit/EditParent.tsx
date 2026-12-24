'use client'
import { useSearchParams } from 'next/navigation'
import { api } from '@/lib/api'
import { OpenRecord } from '@/components/RecordForm'
import ParentForm from '../ParentForm'

/** From the list, which this computer also has offline. */
async function findParent(id: string) {
  const parent = (await api.getParents()).find((p) => p.id === id)
  if (!parent) throw new Error('This parent is not on the school’s records any more.')
  return parent
}

export default function EditParent() {
  const id = useSearchParams().get('id') ?? ''
  return (
    <OpenRecord id={id} load={() => findParent(id)} page={{ section: 'Parents', title: 'Edit Parent / Guardian', back: '/parents' }}>
      {(parent) => <ParentForm shown={parent} />}
    </OpenRecord>
  )
}
