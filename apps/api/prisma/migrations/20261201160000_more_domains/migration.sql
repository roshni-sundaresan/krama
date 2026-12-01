-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Domain" ADD VALUE 'INSURANCE';
ALTER TYPE "Domain" ADD VALUE 'CAPITAL_MARKETS';
ALTER TYPE "Domain" ADD VALUE 'FINTECH';
ALTER TYPE "Domain" ADD VALUE 'HEALTHCARE';
ALTER TYPE "Domain" ADD VALUE 'GOVERNMENT';
ALTER TYPE "Domain" ADD VALUE 'EDUCATION';
ALTER TYPE "Domain" ADD VALUE 'RETAIL_ECOMMERCE';
ALTER TYPE "Domain" ADD VALUE 'TELECOM';
ALTER TYPE "Domain" ADD VALUE 'MANUFACTURING';
ALTER TYPE "Domain" ADD VALUE 'REAL_ESTATE';
ALTER TYPE "Domain" ADD VALUE 'AUTOMOTIVE';
ALTER TYPE "Domain" ADD VALUE 'TRAVEL_HOSPITALITY';
ALTER TYPE "Domain" ADD VALUE 'MEDIA_ENTERTAINMENT';
ALTER TYPE "Domain" ADD VALUE 'ENERGY_UTILITIES';
ALTER TYPE "Domain" ADD VALUE 'LOGISTICS';

