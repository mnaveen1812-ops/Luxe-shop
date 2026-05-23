-- Migration: Add address column to users table
ALTER TABLE users ADD COLUMN address VARCHAR(255) DEFAULT NULL;