import axios from 'axios';

describe('POST /api/practice-sessions', () => {
  it('should create a practice session', async () => {
    const sessionData = {
      sessionId: 'test-session-' + Date.now(),
      durationSeconds: 120,
      endedAt: new Date().toISOString(),
    };

    const res = await axios.post('/api/practice-sessions', sessionData);

    expect(res.status).toBe(201);
    expect(res.data).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        sessionId: sessionData.sessionId,
        durationSeconds: sessionData.durationSeconds,
      })
    );
  });

  it('should return 400 for invalid data', async () => {
    const invalidData = {
      // sessionId missing
      durationSeconds: 120,
      endedAt: new Date().toISOString(),
    };

    try {
      await axios.post('/api/practice-sessions', invalidData);
      fail('Should have thrown 400 error');
    } catch (e) {
      if (axios.isAxiosError(e)) {
        expect(e.response?.status).toBe(400);
      } else {
        throw e;
      }
    }
  });
});
