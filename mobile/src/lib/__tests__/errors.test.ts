import { AppError, friendlyError, toAppError } from '../errors';

describe('toAppError', () => {
  it('strips functions/ and firestore/ prefixes and RNFB message prefixes', () => {
    const e = toAppError({ code: 'functions/failed-precondition', message: '[functions/failed-precondition] Job is closed.' });
    expect(e).toBeInstanceOf(AppError);
    expect(e.code).toBe('failed-precondition');
    expect(e.message).toBe('Job is closed.');
    expect(toAppError({ code: 'firestore/permission-denied', message: 'x' }).code).toBe('permission-denied');
  });
  it('keeps auth/ codes', () => {
    expect(toAppError({ code: 'auth/invalid-credential' }).code).toBe('auth/invalid-credential');
  });
  it('reads details from details or userInfo.details', () => {
    expect(toAppError({ code: 'x', details: { a: 1 } }).details).toEqual({ a: 1 });
    expect(toAppError({ code: 'x', userInfo: { details: { b: 2 } } }).details).toEqual({ b: 2 });
  });
  it('handles junk', () => {
    expect(toAppError(undefined).code).toBe('unknown');
    expect(toAppError('boom').message).toBe('boom');
  });
});

describe('friendlyError', () => {
  it('maps auth codes', () => {
    expect(friendlyError({ code: 'auth/invalid-credential' })).toBe('Email or password is incorrect.');
    expect(friendlyError({ code: 'auth/email-already-in-use' })).toMatch(/already exists/);
    expect(friendlyError({ code: 'auth/something-new' })).toBe('Sign-in failed. Please try again.');
    expect(friendlyError(new Error('x'), { context: 'auth' })).toBe('Sign-in failed. Please try again.');
  });
  it('uses server text for precondition errors and hides bare codes', () => {
    expect(friendlyError({ code: 'functions/failed-precondition', message: 'This job is closed.' })).toBe('This job is closed.');
    expect(friendlyError(new AppError('permission-denied'))).toBe('You don’t have permission to do that.');
    expect(friendlyError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' })).toBe(
      'You don’t have permission to do that.'
    );
    expect(friendlyError({ code: 'not-found', message: 'NOT_FOUND' })).toBe('That item no longer exists.');
  });
  it('apply context', () => {
    expect(friendlyError(new AppError('already-exists'), { context: 'apply' })).toBe('You already applied to this job.');
    expect(friendlyError(new AppError('failed-precondition'), { context: 'apply' })).toBe(
      'This job isn’t taking applications right now.'
    );
    expect(friendlyError(new AppError('not-found'), { context: 'apply' })).toBe('This job is no longer available.');
  });
  it('offline wording depends on context', () => {
    expect(friendlyError(new AppError('unavailable'))).toMatch(/Can’t reach Leta/);
    expect(friendlyError(new AppError('unavailable'), { context: 'save' })).toMatch(/Couldn’t save/);
  });
  it('quota', () => {
    expect(friendlyError(new AppError('resource-exhausted'))).toBe('You’ve reached your plan’s limit.');
  });
  it('fallback', () => {
    expect(friendlyError(null)).toBe('Something went wrong. Please try again.');
    expect(friendlyError(new AppError('internal'))).toMatch(/servers hit a snag/);
  });
});
