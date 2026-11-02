// Stub TPS provider: performs no live check. Screen numbers with a TPS
// screening service and import the result CSV (Leads → TPS import) instead.
export default {
  name: 'stub',
  live: false,
  async check(phones) {
    return phones.map((phone) => ({ phone, status: 'unknown' }));
  },
};
