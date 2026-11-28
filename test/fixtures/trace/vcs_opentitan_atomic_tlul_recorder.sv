// SPDX-License-Identifier: MPL-2.0
// Bind to the OpenTitan pre-bus RV32A adapter testbench to record its memory bus.
`timescale 1ns/1ps
module wave_atomic_tlul_recorder (
  input logic clk,
  input logic rst_n,
  input tlul_pkg::tl_h2d_t h2d,
  input tlul_pkg::tl_d2h_t d2h
);
  wire [$bits(h2d)-1:0] packed_h2d = h2d;
  wire [$bits(d2h)-1:0] packed_d2h = d2h;
  longint unsigned stream;
  longint unsigned transfers[int unsigned];

  initial begin
    $dumpfile("memory_bus.vcd");
    $dumpvars(0, clk, rst_n, packed_h2d, packed_d2h);
    $fsdbDumpfile("memory_bus.fsdb");
    $fsdbDumpvars(0, clk, rst_n, packed_h2d, packed_d2h);
    stream = $fsdbTrans_create_stream_begin("rv32a_atomic_adapter.memory_tlul");
    $fsdbTrans_create_stream_end(stream);
  end

  always @(posedge clk) begin
    if (!rst_n) begin
      foreach (transfers[source]) $fsdbTrans_end(transfers[source]);
      transfers.delete();
    end else begin
      bit response, retire_first;
      int unsigned d_source;
      response = d2h.d_valid && h2d.d_ready;
      d_source = int'(d2h.d_source);
      retire_first = response && transfers.exists(d_source);
      if (retire_first) begin
        $fsdbTrans_end(transfers[d_source]);
        transfers.delete(d_source);
      end
      if (h2d.a_valid && d2h.a_ready) begin
        int unsigned source_id, address;
        string operation;
        source_id = int'(h2d.a_source);
        address = h2d.a_address;
        operation = h2d.a_opcode.name();
        if (transfers.exists(source_id))
          $fatal(1, "TL-UL source %0d already outstanding", source_id);
        transfers[source_id] = $fsdbTrans_begin(stream, "+type+transaction");
        $fsdbTrans_set_label(transfers[source_id], operation);
        $fsdbTrans_add_attribute(transfers[source_id], source_id);
        $fsdbTrans_add_attribute(transfers[source_id], address);
      end
      if (response && !retire_first) begin
        if (!transfers.exists(d_source))
          $fatal(1, "TL-UL response for unknown source %0d", d_source);
        $fsdbTrans_end(transfers[d_source]);
        transfers.delete(d_source);
      end
    end
  end
endmodule

bind rv32a_atomic_adapter_tb wave_atomic_tlul_recorder wave_memory_bus (
  .clk(clk), .rst_n(rst_n), .h2d(memory_h2d), .d2h(memory_d2h)
);
