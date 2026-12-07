#!/bin/bash

# Audio Transcription App - Installation Script
# Supports macOS and Linux

set -e

echo "🎵 Audio Transcription App - Installation Script"
echo "=================================================="
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Functions
log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Check if command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Detect OS
detect_os() {
    if [[ "$OSTYPE" == "darwin"* ]]; then
        OS="macos"
        log_info "Detected macOS"
    elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
        OS="linux"
        log_info "Detected Linux"
        
        # Detect Linux distribution
        if command_exists apt-get; then
            DISTRO="ubuntu"
        elif command_exists yum; then
            DISTRO="rhel"
        elif command_exists pacman; then
            DISTRO="arch"
        else
            DISTRO="unknown"
        fi
        log_info "Distribution: $DISTRO"
    else
        log_error "Unsupported operating system: $OSTYPE"
        exit 1
    fi
}

# Check Node.js installation
check_nodejs() {
    log_info "Checking Node.js installation..."
    
    if ! command_exists node; then
        log_error "Node.js is not installed!"
        log_info "Please install Node.js from https://nodejs.org"
        log_info "Recommended version: Node.js 16 or higher"
        exit 1
    fi
    
    NODE_VERSION=$(node --version)
    log_success "Node.js found: $NODE_VERSION"
    
    # Check for npm first (more stable), then pnpm
    PACKAGE_MANAGER=""
    if command_exists npm; then
        PACKAGE_MANAGER="npm"
        NPM_VERSION=$(npm --version)
        log_success "npm found: $NPM_VERSION"
    elif command_exists pnpm; then
        PACKAGE_MANAGER="pnpm"
        PNPM_VERSION=$(pnpm --version)
        log_success "pnpm found: $PNPM_VERSION"
    else
        log_error "Neither npm nor pnpm is installed!"
        exit 1
    fi
}

# Check Python installation
check_python() {
    log_info "Checking Python installation..."
    
    PYTHON_CMD=""
    if command_exists python3; then
        PYTHON_CMD="python3"
    elif command_exists python; then
        PYTHON_VERSION=$(python --version 2>&1)
        if [[ $PYTHON_VERSION == *"Python 3"* ]]; then
            PYTHON_CMD="python"
        fi
    fi
    
    if [[ -z "$PYTHON_CMD" ]]; then
        log_error "Python 3 is not installed!"
        log_info "Please install Python 3.8 or higher from https://python.org"
        exit 1
    fi
    
    PYTHON_VERSION=$($PYTHON_CMD --version)
    log_success "Python found: $PYTHON_VERSION"
    
    # Check pip
    PIP_CMD=""
    if command_exists pip3; then
        PIP_CMD="pip3"
    elif command_exists pip; then
        PIP_CMD="pip"
    fi
    
    if [[ -z "$PIP_CMD" ]]; then
        log_error "pip is not installed!"
        log_info "Please install pip for Python package management"
        exit 1
    fi
    
    PIP_VERSION=$($PIP_CMD --version)
    log_success "pip found: $PIP_VERSION"
}

# Install FFmpeg
install_ffmpeg() {
    log_info "Checking FFmpeg installation..."
    
    if command_exists ffmpeg; then
        FFMPEG_VERSION=$(ffmpeg -version | head -n 1)
        log_success "FFmpeg already installed: $FFMPEG_VERSION"
        return
    fi
    
    log_info "Installing FFmpeg..."
    
    if [[ "$OS" == "macos" ]]; then
        if command_exists brew; then
            brew install ffmpeg
        else
            log_warning "Homebrew not found. Please install FFmpeg manually:"
            log_info "1. Install Homebrew: /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""
            log_info "2. Then run: brew install ffmpeg"
            return
        fi
    elif [[ "$OS" == "linux" ]]; then
        case "$DISTRO" in
            "ubuntu")
                sudo apt-get update
                sudo apt-get install -y ffmpeg
                ;;
            "rhel")
                sudo yum install -y epel-release
                sudo yum install -y ffmpeg
                ;;
            "arch")
                sudo pacman -S --noconfirm ffmpeg
                ;;
            *)
                log_warning "Unknown Linux distribution. Please install FFmpeg manually"
                return
                ;;
        esac
    fi
    
    if command_exists ffmpeg; then
        log_success "FFmpeg installed successfully"
    else
        log_error "FFmpeg installation failed"
    fi
}

# Install Ollama
install_ollama() {
    log_info "Checking Ollama installation..."
    
    if command_exists ollama; then
        log_success "Ollama already installed"
    else
        log_info "Installing Ollama..."
        curl -fsSL https://ollama.ai/install.sh | sh
        
        # Wait for Ollama to be available
        sleep 5
    fi
    
    # Start Ollama service on Linux
    if [[ "$OS" == "linux" ]]; then
        if command_exists systemctl; then
            log_info "Starting Ollama service..."
            sudo systemctl enable ollama || log_warning "Failed to enable Ollama service"
            sudo systemctl start ollama || log_warning "Failed to start Ollama service"
            sleep 3
        fi
    fi
    
    # Pull Mistral model
    log_info "Pulling Mistral model (this may take several minutes)..."
    if command_exists ollama; then
        ollama pull mistral || log_warning "Failed to pull Mistral model. You can run 'ollama pull mistral' later."
        log_success "Mistral model installed"
    else
        log_warning "Ollama not found. Please install manually from https://ollama.ai"
        log_info "After installation, run: ollama pull mistral"
    fi
}

# Install Node.js dependencies
install_node_deps() {
    log_info "Installing Node.js dependencies..."
    log_info "Using package manager: $PACKAGE_MANAGER"
    $PACKAGE_MANAGER install
    log_success "Node.js dependencies installed"
}

# Install Python dependencies
install_python_deps() {
    log_info "Installing Python dependencies..."
    
    # Use the correct pip command
    if command_exists pip3; then
        pip3 install -r requirements.txt
    else
        pip install -r requirements.txt
    fi
    
    log_success "Python dependencies installed"
}

# Create necessary directories
create_directories() {
    log_info "Creating necessary directories..."
    
    mkdir -p data
    mkdir -p src/public/uploads  
    mkdir -p logs
    
    log_success "Directories created"
}

# Set file permissions
set_permissions() {
    log_info "Setting file permissions..."
    
    chmod +x src/scripts/whisper_transcribe.py
    chmod +x scripts/install-dependencies.js
    chmod +x install.sh
    
    log_success "Permissions set"
}

# Main installation function
main() {
    echo ""
    log_info "Starting installation process..."
    echo ""
    
    # Detect operating system
    detect_os
    
    # Check prerequisites
    check_nodejs
    check_python
    
    # Create directories
    create_directories
    
    # Install dependencies
    install_node_deps
    install_python_deps
    install_ffmpeg
    install_ollama
    
    # Set permissions
    set_permissions
    
    # Success message
    echo ""
    echo "🎉 Installation Complete!"
    echo "======================="
    echo ""
    log_success "Your Audio Transcription App is ready to use!"
    echo ""
    echo "📋 To start the application:"
    echo "   npm start"
    echo ""
    echo "🔧 For development mode:"
    echo "   npm run dev"
    echo ""
    echo "🌟 Features installed:"
    echo "   ✅ Node.js backend with Express & SQLite"
    echo "   ✅ Whisper for audio transcription"
    echo "   ✅ Ollama + Mistral for text organization"
    echo "   ✅ Modern web interface with drag & drop"
    echo "   ✅ Export to TXT, Markdown, and PDF"
    echo "   ✅ Search and history functionality"
    echo "   ✅ 100% offline operation"
    echo ""
    echo "🚀 Open http://localhost:8080 in your browser after starting!"
    echo ""
}

# Run main installation
main