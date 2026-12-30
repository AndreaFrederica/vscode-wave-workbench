// SPDX-License-Identifier: MPL-2.0
package port_types_pkg;
  typedef enum logic [3:0] { Idle, Read, Write } op_t;
  typedef enum logic signed [1:0] { Min = -2, Zero = 0, Max = 1 } signed_t;
  typedef enum bit [4:5] { Off, On } enables_t;
endpackage

module legacy_stage(d, q);
  input [3:0] d;
  output [3:0] q;
  wire [3:0] d;
  reg [3:0] q;
  always @* q = d;
endmodule

module port_types_consumer(
  input port_types_pkg::op_t op_i,
  input port_types_pkg::signed_t signed_i,
  input port_types_pkg::enables_t enables_i,
  input wire [1:0] slice_i,
  input wire is_zero_i,
  input wire is_equal_i,
  input wire different_i,
  input wire identical_i,
  input wire changed_i,
  input wire less_i,
  input wire more_i,
  input wire le_i,
  input wire ge_i,
  input wire both_i,
  input wire either_i,
  output wire [3:0] op_o
);
  assign op_o = op_i;
endmodule

module port_types_tb;
  import port_types_pkg::*;
  logic [3:0] data, other;
  wire [3:0] middle, result;
  op_t operation;
  always_comb operation = op_t'(data);
  legacy_stage legacy(.d(data), .q(middle));
  port_types_consumer dut(
    .op_i(port_types_pkg::op_t'(middle)),
    .signed_i(port_types_pkg::signed_t'(middle)),
    .enables_i(port_types_pkg::enables_t'(middle)),
    .slice_i(operation[1:0]),
    .is_zero_i(middle == 0),
    .is_equal_i(middle == other),
    .different_i(middle != other),
    .identical_i(middle === other),
    .changed_i(middle !== other),
    .less_i(middle < other),
    .more_i(middle > other),
    .le_i(middle <= other),
    .ge_i(middle >= other),
    .both_i(middle && other),
    .either_i(middle || other),
    .op_o(result)
  );

  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, port_types_tb);
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, port_types_tb);
    end
    data = 4'b0000;
    other = 4'b0001;
    #2 data = 4'b0001;
    #2 data = 4'b0010;
    #2 data = 4'b00xz;
    #2 other = 4'b00xz;
    #2 $finish;
  end
endmodule
