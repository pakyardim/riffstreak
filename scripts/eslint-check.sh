#!/bin/bash

# ESLint Quick Check Script
# This script helps you quickly check and fix common ESLint issues

set -e

echo "🔍 ESLint Quick Check for TypeScript Projects"
echo "=============================================="
echo ""

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${BLUE}ℹ️  $1${NC}"
}

print_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

# Check if ESLint is installed
if ! command -v eslint &> /dev/null; then
    print_error "ESLint is not installed or not in PATH"
    exit 1
fi

print_success "ESLint is installed"
echo ""

# Menu
echo "What would you like to do?"
echo ""
echo "1) Check all files (no fixes)"
echo "2) Check and auto-fix all files"
echo "3) Check only affected files (based on git)"
echo "4) Check specific directory"
echo "5) Show ESLint configuration"
echo "6) Exit"
echo ""
read -p "Enter your choice (1-6): " choice

case $choice in
    1)
        print_status "Checking all files..."
        pnpm lint:check
        ;;
    2)
        print_status "Checking and fixing all files..."
        pnpm lint:fix
        print_success "Auto-fix complete!"
        ;;
    3)
        print_status "Checking affected files..."
        pnpm lint:affected
        ;;
    4)
        read -p "Enter directory path (relative to project root): " dir
        print_status "Checking $dir..."
        eslint "$dir" --max-warnings=0
        ;;
    5)
        print_status "ESLint configuration:"
        cat eslint.config.mjs
        ;;
    6)
        print_status "Exiting..."
        exit 0
        ;;
    *)
        print_error "Invalid choice"
        exit 1
        ;;
esac

echo ""
print_success "Done!"
