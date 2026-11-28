// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_output_replay_tb.h"
#include "verilator_output_checkpoint.h"
#include <bitset>
#include <fstream>
#include <iostream>
#include <string>

namespace {
#ifdef WW_TEST_CHUNKED_OUTPUT
using Output = wave_workbench::CheckpointOutputFile;
#else
using Output = wave_workbench::CheckpointOutputBuffer;
#endif
Output* output;
std::uint32_t outputSignature = 0;
bool injectDifference;
}

extern "C" void write_output(unsigned payload) {
  const auto byte = static_cast<unsigned char>(payload ^ (injectDifference ? 1 : 0));
#ifdef WW_TEST_CHUNKED_OUTPUT
  std::string record(768 * 1024 + 2, static_cast<char>(byte));
  record.back() = '\0';
  output->append(record);
#else
  const char record[]{static_cast<char>(byte), '\0'};
  output->append(std::string_view{record, sizeof(record)});
#endif
  outputSignature = (outputSignature * 33) ^ byte;
}

int main() {
  VerilatedContext context;
  Vverilator_output_replay_tb model{&context};
  std::uint32_t tick = 0;
  Output stream;
  output = &stream;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick, stream, outputSignature);
  injectDifference = restored && std::ifstream("alter-output").good();
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.payload = 19 * (tick - 1);
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (stream.exportCommand(command, tick) ||
        wave_workbench::checkpoint_command(command, tick, context, model, tick, stream, outputSignature))
      continue;
    if (command == "advance" && tick < 22) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 2;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":true,"
#ifdef WW_TEST_CHUNKED_OUTPUT
              << "\"chunkedOutput\":true,"
#endif
              << "\"bufferedOutput\":true,\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == 22 ? "true" : "false")
              << ",\"values\":{\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.writes\":\"" << std::bitset<32>(model.writes)
              << "\",\"TOP.output_signature\":\"" << std::bitset<32>(outputSignature)
              << "\"}}}" << std::endl;
  }
  model.final();
}
