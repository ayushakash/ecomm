const mongoose = require('mongoose');
const Area = require('../models/Area');
require('dotenv').config();

/**
 * Seed Ranchi areas (zone → area) for area-wise pricing and partner seats.
 * Idempotent upsert by name: new areas are inserted; existing ones keep admin edits
 * unless --force is passed (then zone/order/center/radius/pincodes are reset to these values).
 * Centers are approximate locality centers; pincodes are the usual India Post codes for the locality.
 * Usage: node scripts/seedAreas.js [--force]
 */

const RANCHI_AREAS = [
  // Central
  { zone: 'Central', name: 'Kadru', center: { lat: 23.3535, lng: 85.3170 }, radiusKm: 2, pincodes: ['834002'] },
  { zone: 'Central', name: 'Doranda', center: { lat: 23.3330, lng: 85.3220 }, radiusKm: 2.5, pincodes: ['834002'] },
  { zone: 'Central', name: 'Harmu', center: { lat: 23.3590, lng: 85.3000 }, radiusKm: 2, pincodes: ['834002', '834012'] },
  { zone: 'Central', name: 'Ashok Nagar', center: { lat: 23.3480, lng: 85.3070 }, radiusKm: 1.5, pincodes: ['834002'] },
  { zone: 'Central', name: 'Argora', center: { lat: 23.3530, lng: 85.2880 }, radiusKm: 2, pincodes: ['834002'] },
  { zone: 'Central', name: 'Upper Bazar / Lalpur', center: { lat: 23.3720, lng: 85.3300 }, radiusKm: 2, pincodes: ['834001'] },
  // North
  { zone: 'North', name: 'Kanke', center: { lat: 23.4330, lng: 85.3200 }, radiusKm: 3, pincodes: ['834006'] },
  { zone: 'North', name: 'Ratu', center: { lat: 23.4220, lng: 85.2160 }, radiusKm: 4, pincodes: ['835222'] },
  { zone: 'North', name: 'Bariatu', center: { lat: 23.3930, lng: 85.3500 }, radiusKm: 2, pincodes: ['834009'] },
  { zone: 'North', name: 'Morabadi', center: { lat: 23.3950, lng: 85.3330 }, radiusKm: 2, pincodes: ['834008'] },
  { zone: 'North', name: 'Pandra', center: { lat: 23.3990, lng: 85.2930 }, radiusKm: 2.5, pincodes: ['834005'] },
  { zone: 'North', name: 'Booty More', center: { lat: 23.4010, lng: 85.3720 }, radiusKm: 2.5, pincodes: ['834009'] },
  // East
  { zone: 'East', name: 'Kokar', center: { lat: 23.3800, lng: 85.3540 }, radiusKm: 2, pincodes: ['834001'] },
  { zone: 'East', name: 'Namkum', center: { lat: 23.3460, lng: 85.3720 }, radiusKm: 3, pincodes: ['834010'] },
  { zone: 'East', name: 'Tatisilwai', center: { lat: 23.3480, lng: 85.4250 }, radiusKm: 3, pincodes: ['835103'] },
  { zone: 'East', name: 'Lowadih / Samlong', center: { lat: 23.3610, lng: 85.3880 }, radiusKm: 2.5, pincodes: ['834010'] },
  // South/West
  { zone: 'South/West', name: 'Hatia', center: { lat: 23.3080, lng: 85.2930 }, radiusKm: 3, pincodes: ['834003'] },
  { zone: 'South/West', name: 'Dhurwa', center: { lat: 23.3220, lng: 85.2730 }, radiusKm: 3, pincodes: ['834004'] },
  { zone: 'South/West', name: 'Tupudana', center: { lat: 23.2870, lng: 85.3010 }, radiusKm: 3, pincodes: ['834003'] },
  { zone: 'South/West', name: 'Piska More', center: { lat: 23.3850, lng: 85.2880 }, radiusKm: 2, pincodes: ['834005'] },
  { zone: 'South/West', name: 'Kathal More', center: { lat: 23.3620, lng: 85.2680 }, radiusKm: 2.5, pincodes: ['834004'] },
  // Outskirts
  { zone: 'Outskirts', name: 'Ormanjhi', center: { lat: 23.4740, lng: 85.4720 }, radiusKm: 5, pincodes: ['835219'] },
  { zone: 'Outskirts', name: 'Kanke Dam', center: { lat: 23.4120, lng: 85.3130 }, radiusKm: 2, pincodes: ['834006', '834008'] },
  { zone: 'Outskirts', name: 'Sanga', center: { lat: 23.3720, lng: 85.4560 }, radiusKm: 4, pincodes: ['835103'] },
  { zone: 'Outskirts', name: 'Tetri / Chutupalu', center: { lat: 23.5220, lng: 85.4280 }, radiusKm: 5, pincodes: ['829101'] },
];

/** Upsert every Ranchi area by name; returns { inserted, updated }. */
async function seedAreas({ force = false } = {}) {
  const orderInZone = {};
  const ops = RANCHI_AREAS.map((area) => {
    orderInZone[area.zone] = (orderInZone[area.zone] || 0) + 1;
    const values = { ...area, cityName: 'Ranchi', displayOrder: orderInZone[area.zone] };
    const { name, ...rest } = values;
    return {
      updateOne: {
        filter: { name },
        update: force
          ? { $set: rest, $setOnInsert: { name, isActive: true } }
          : { $setOnInsert: { ...values, isActive: true } },
        upsert: true
      }
    };
  });
  const result = await Area.bulkWrite(ops);
  return { inserted: result.upsertedCount, updated: result.modifiedCount };
}

if (require.main === module) {
  (async () => {
    try {
      const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/construction-ecommerce';
      await mongoose.connect(MONGODB_URI);
      console.log('✅ Connected to MongoDB');
      const { inserted, updated } = await seedAreas({ force: process.argv.includes('--force') });
      console.log(`✅ Ranchi areas: ${inserted} inserted, ${updated} updated, ${RANCHI_AREAS.length} total`);
    } catch (error) {
      console.error('❌ Seeding areas failed:', error);
      process.exitCode = 1;
    } finally {
      await mongoose.disconnect();
    }
  })();
}

module.exports = { RANCHI_AREAS, seedAreas };
