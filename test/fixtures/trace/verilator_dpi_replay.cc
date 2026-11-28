// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_dpi_replay_tb.h"
#include "verilator_file_checkpoint.h"
#include <bitset>
#include <iostream>
#include <memory>
#include <string>

namespace {
std::unique_ptr<wave_workbench::CheckpointInputFile> input;
constexpr std::uint16_t endOfFile = 256;
std::uint16_t reply = endOfFile;
bool ready = false;
}

extern "C" int take_reply() {
  if (!ready) return -2;
  ready = false;
  return reply == endOfFile ? -1 : reply;
}

extern "C" void request_byte() {
  const int byte = input->readByte();
  reply = byte < 0 ? endOfFile : static_cast<std::uint16_t>(byte);
  ready = true;
}

int main() {
  VerilatedContext context;
  Vverilator_dpi_replay_tb model{&context};
  input = std::make_unique<wave_workbench::CheckpointInputFile>("dpi-input.bin");
  std::uint32_t tick = 0;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick, *input, reply, ready);
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.enable = tick != 5;
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick, *input, reply, ready))
      continue;
    if (command == "advance" && tick < 24) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 2;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":true,"
              << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == 24 ? "true" : "false")
              << ",\"values\":{\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.result\":\"" << std::bitset<32>(model.result)
              << "\",\"TOP.file_offset\":\"" << std::bitset<64>(input->position())
              << "\",\"TOP.reply_ready\":\"" << unsigned(ready)
              << "\"}}}" << std::endl;
  }
  model.final();
}
