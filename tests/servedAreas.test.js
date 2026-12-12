/**
 * GET /api/settings/public → servedAreas: the 4 base areas plus areas with an approved, non-waitlisted partner.
 */
const request = require('supertest');
const app = require('../server');
const Area = require('../models/Area');
const { seedAreas } = require('../scripts/seedAreas');
const { createMerchant } = require('./helpers/fixtures');

const BASE = ['Kadru', 'Harmu', 'Ashok Nagar', 'Doranda'];
let areas;
beforeEach(async () => {
  await seedAreas();
  areas = Object.fromEntries((await Area.find().lean()).map((a) => [a.name, a]));
});

const servedAreas = async () => (await request(app).get('/api/settings/public').expect(200)).body.servedAreas;

describe('servedAreas', () => {
  it('lists only the 4 base areas when no area partner is approved', async () => {
    expect(await servedAreas()).toEqual(BASE);
  });

  it('adds an area once a partner there is approved', async () => {
    const { merchant } = await createMerchant({ areaId: areas.Kokar._id, activeStatus: 'pending' });
    expect(await servedAreas()).toEqual(BASE);
    merchant.activeStatus = 'approved';
    await merchant.save();
    expect(await servedAreas()).toEqual([...BASE, 'Kokar']);
  });

  it('ignores waitlisted partners and does not duplicate base areas', async () => {
    await createMerchant({ areaId: areas.Kokar._id, waitlist: true });
    await createMerchant({ areaId: areas.Harmu._id });
    expect(await servedAreas()).toEqual(BASE);
  });
});
