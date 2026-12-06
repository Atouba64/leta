import { useMemo } from 'react';

import { AppError } from '@/lib/errors';
import { addDoc, collection, db, doc, limit, orderBy, query, serverTimestamp, updateDoc, where } from '@/lib/firebase';
import { useSession } from '@/lib/session';

import type { SupportCategory } from './constants';
import { supportMessageFromSnap, supportTicketFromSnap } from './converters';
import { useCollection, useDocument, type Loadable } from './hooks';
import type { SupportMessage, SupportTicket } from './models';

export function useMySupportTickets(): Loadable<SupportTicket[]> {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const q = useMemo(
    () => (uid ? query(collection(db, 'support_tickets'), where('requesterId', '==', uid), orderBy('createdAt', 'desc'), limit(100)) : null),
    [uid]
  );
  return useCollection(q, supportTicketFromSnap, `tickets:${uid ?? 'none'}`);
}

export function useSupportTicket(ticketId: string | null | undefined): Loadable<SupportTicket | null> {
  return useDocument(ticketId ? `support_tickets/${ticketId}` : null, supportTicketFromSnap);
}

export function useSupportMessages(ticketId: string | null | undefined): Loadable<SupportMessage[]> {
  const q = useMemo(
    () => (ticketId ? query(collection(db, 'support_tickets', ticketId, 'messages'), orderBy('createdAt', 'asc'), limit(200)) : null),
    [ticketId]
  );
  return useCollection(q, supportMessageFromSnap, `ticketMsgs:${ticketId ?? 'none'}`);
}

export async function createSupportTicket(input: {
  uid: string;
  role: string;
  email: string | null;
  category: SupportCategory;
  subject: string;
  body: string;
  jobId?: string | null;
}): Promise<string> {
  const subject = input.subject.trim().slice(0, 200);
  const body = input.body.trim().slice(0, 5000);
  if (!subject) throw new AppError('invalid-argument', 'Enter a short subject.', { field: 'subject' });
  if (!body) throw new AppError('invalid-argument', 'Tell us what you need help with.', { field: 'body' });
  const ref = await addDoc(collection(db, 'support_tickets'), {
    requesterId: input.uid,
    requesterRole: input.role.slice(0, 40),
    requesterEmail: input.email,
    subject,
    body,
    category: input.category,
    jobId: input.jobId || null,
    status: 'open',
    priority: 'normal',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function sendSupportReply(input: { ticketId: string; uid: string; body: string }): Promise<void> {
  const body = input.body.trim().slice(0, 5000);
  if (!body) throw new AppError('invalid-argument', 'Write a message first.', { field: 'body' });
  await addDoc(collection(db, 'support_tickets', input.ticketId, 'messages'), {
    senderId: input.uid,
    senderRole: 'requester',
    body,
    createdAt: serverTimestamp(),
  });
}

export async function setSupportTicketStatus(ticketId: string, status: 'open' | 'resolved'): Promise<void> {
  await updateDoc(doc(db, 'support_tickets', ticketId), {
    status,
    updatedAt: serverTimestamp(),
  });
}
